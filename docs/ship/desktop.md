<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-029a","rule.nimi.platform.app-ecosystem.p-napp-035a"],"sources":["app-tools/README.md","app-tools/lib/app-pack.mjs"]} -->

# Package a desktop app

Import your `.nimiapp` into Home and complete a task from the installed copy. You can stop after [local import](#local) for a private trial. To make the app discoverable, [publish to GitHub](#release) and submit it for review.

## 1. Choose a target and build

Use the carrier in your manifest to select a build target.

| Carrier | Build / Pack Target | Output | Build Host Requirement |
| --- | --- | --- | --- |
| **`managed-web`** | `desktop-universal` | One universal `.nimiapp` running on both macOS arm64 and Windows x64 | Any OS with [compatible Node.js and pnpm](/start/install) |
| **`native`** | `macos-aarch64`, `windows-x86_64` | Platform-specific `.nimiapp` archives (with release metadata aggregated via `--aggregate`) | Build each target on its matching OS/architecture (with matching native Kit protected-local package) |

### `managed-web` (Universal Desktop Package)

```bash
pnpm exec nimi-app build --target desktop-universal --production
pnpm exec nimi-app pack --target desktop-universal --production
```

### `native` (Platform-Specific Electron Package)

Run on the matching host OS (`macos-aarch64` on Apple Silicon macOS, `windows-x86_64` on Windows x64):

```bash
# macOS Apple Silicon
pnpm exec nimi-app build --target macos-aarch64 --production
pnpm exec nimi-app pack --target macos-aarch64 --production

# Windows x64
pnpm exec nimi-app build --target windows-x86_64 --production
pnpm exec nimi-app pack --target windows-x86_64 --production
```

Packed `.nimiapp` archives and release metadata are written under `dist/nimi-app/`.

> [!NOTE] Local `.tgz` Override Boundary
> Complete local `.tgz` overrides in `pnpm-workspace.yaml` are allowed when testing `pack --target <t> --production` locally, but `check --production` and `build --production` reject local tarballs. Always publish against released npm registry versions.

## 2. Try the installed copy in Home {#local}

Before publishing to GitHub Releases, test the exact `.nimiapp` artifact inside installed **Nimi Home** (without Developer Mode shortcuts):

1. Open **Nimi Home → Apps → Add App → Import local package**.
2. Select the packed `.nimiapp` archive from `dist/nimi-app/`.
3. Launch the installed App from Home and run through a real user journey:
   - Open Nimi Center, bind a model to each required slot, and execute a real AI call.
   - Verify App-private storage persists across closing and reopening the App.
   - Verify `NIMI_APP.md` renders accurately in Home's App details view.

An imported local package is immutable once installed; to test a new build, increment or rebuild the archive and import again.

## 3. Publish from your GitHub repository {#release}

Public catalog Apps must live in a public GitHub repository with immutable releases and protected release tags:

1. In GitHub **Settings → General → Releases**, enable **Release immutability**.
2. In **Settings → Rules → Rulesets**, create an active tag ruleset protecting `v*` (plus `storefront-*-v*` if publishing Storefront bundles) with **Restrict updates** and **Restrict deletions** enabled.
3. Create a fine-grained Personal Access Token scoped **only** to your App repository with **Administration: Read-only** permission, and save it as GitHub Actions secret `NIMI_REPOSITORY_ADMIN_TOKEN`.
4. Run `pnpm exec nimi-app sync` and commit `.github/workflows/nimi-app-release.yml`, confirm `package.json` `version` matches your release version, then push an annotated tag from the default branch:

```bash
git tag -a v0.1.0 -m "Release 0.1.0"
git push origin v0.1.0
```

`.github/workflows/nimi-app-release.yml` builds the target `.nimiapp` archives, runs production verification, and publishes the immutable GitHub Release assets with checksums.

## 4. Submit the release and check the catalog entry

1. Follow the [Nimi App Registry](https://github.com/nimiplatform/nimi-app-registry) process with your app ID, source repository, release tag and artifact digests. For a first public listing, prepare [Storefront copy and artwork](/ship/#storefront).
2. Maintainers review the manifest, source, release immutability, safety disclosures and digests. Once the release is admitted and the listing is active, install from the Home catalog and repeat the task you tried locally.
3. Use a new version and tag for updates. Desktop packages, [Hosted Web](/ship/web-and-mobile) and listing revisions can change independently. Once a second version is admitted, upgrade from the first and check that existing user data still opens.

## Source Basis

- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`app-tools/lib/app-pack.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-pack.mjs)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)

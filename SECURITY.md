# Security Policy

## Reporting a Vulnerability

Please keep reports private. Use either channel below. To check an installer, go to [Signed Artifact Verification](#signed-artifact-verification).

- [GitHub Security Advisory](https://github.com/nimiplatform/nimi/security/advisories/new) (preferred): open a private report in this repository.
- Email: [`security@nimi.ai`](mailto:security@nimi.ai)

Include the product version or commit, the platform and the following details. Remove credentials and private user data from any logs.

- affected component (for example, `runtime`, `nimi-cognition`, `sdks/typescript`, `packages/app-shell`, `kit`, `app-tools`, `apps/desktop`, `proto`, `apps/web`, `apps/hosted-web` or `apps/install-gateway`)
- reproduction steps or proof of concept
- impact assessment
- suggested mitigation if available

## Supported Versions

Security fixes are provided for the latest `main` branch and the newest tagged release line.

## Response SLA

- Initial acknowledgement: within 72 hours
- Triage result: within 7 calendar days
- Fix timeline: depends on severity and exploitability

## Disclosure

After mitigation is available, we coordinate responsible disclosure and publish a security note in release notes and the changelog.

## Signed Artifact Verification

### Official Download Entry Points & Release Channels

Current official installers, bundled components, minimum OS requirements, SHA-256 digests, and channel status are published on the [Download page](https://nimi.ai/download) and [GitHub Releases](https://github.com/nimiplatform/nimi/releases) under the `nimi/v<version>` tag namespace (component packages use independent tag prefixes).

- **Supported full-product installer platforms**: **macOS Apple Silicon (`arm64`)** `.pkg` and **Windows (`x86_64`)** `.exe`. Linux and Intel macOS are not supported full-product installer targets at this stage. Using Nimi requires a Nimi account with browser sign-in.
- **Protected installation layout**: Official installers deploy Desktop Home, Runtime and required system helpers into protected program locations while keeping user data separate from program files (requiring explicit authorization for data deletion).
- **Channel identification**: Because Beta tags do not always carry a `-preview.N` suffix, determine release stage from the GitHub Release flags and the verified payload’s `channel` field (`beta` vs `stable`) rather than tag or filename suffixes alone.

### Release Metadata and Platform Verification Policy

- **Ed25519 update manifests vs. build records**: Official full-product releases ship platform **update** JSON manifests (`nimi-update-<target>.json`) as timed Ed25519-signed envelopes verified via `verifyProductEnvelope` against the admitted public key in `config/product-update-policy.mjs`, binding the exact installer SHA-256 digest, byte size, channel, and freshness window. Accompanying platform **build** JSON files (`nimi-build-<target>.json`) are ordinary builder sidecar records rather than independently signed envelopes—do not treat build records as standalone signature verification evidence.
- **macOS signing expectations**: The platform release pipeline requires Apple Developer ID signing, notarization, and stapling for admitted macOS `arm64` `.pkg` installers. Manifest signature verification confirms release metadata integrity and does not replace OS-level signature verification on the downloaded binary.
- **Windows Beta installers are unsigned** (`NotSigned`). While production Authenticode signing is inactive, Windows protected-local trust for Desktop, Runtime and Nimi App sessions is established through the combination of Ed25519-signed platform update metadata, the complete Windows installed inventory JSON, and protected `Program Files` ownership with locked-byte verification. An unsigned file (`NotSigned`) never grants privileges on its own.
- **Historical baseline check (`2026-10-14`, `nimi/v0.2.4`)**: As verified on 2026-10-14 for the initial Public Beta release `nimi/v0.2.4` (7 release-owned assets: macOS `.pkg`, Windows `.exe`, macOS/Windows update manifests and build records, and Windows installed inventory JSON), both platform update manifests verified cleanly against the repository's platform Ed25519 public key (`channel: "beta"`). Always consult [nimi.ai/download](https://nimi.ai/download) and the exact `nimi/v*` GitHub Release for current assets and OS baselines.

### Certificates, Historical Previews, and Third-Party Scope

- **No development certificates required**: Official Public Beta installers never require installing development root certificates or disabling OS security features. The repository's self-signed development certificate tooling is strictly for local source builds and is never used as a release-signing substitute. Any `Root` or `TrustedPublisher` certificate cleanup notes apply only to historical local development setups or withdrawn early previews.
- **Metadata vs. Authenticode**: Ed25519-signed release metadata and blob signatures authenticate release manifests and asset digests; they do not make an `.exe` or `.node` binary Windows Authenticode-signed. Until a Windows artifact carries a verified Authenticode signature, do not infer a Windows publisher identity from filenames or release metadata.
- **Signing boundaries and third-party notices**: Nimi's signing identity is never applied to third-party Apps or separately acquired upstream binaries. Runtime embeds and links third-party open-source components—including the [LocateAnything loader](runtime/internal/engine/assets/locateanything_loader/NOTICE.md) and Go libraries—which remain governed by their respective licenses and attribution notices. See the canonical [Code signing policy](https://nimi.ai/code-signing) for full policy details.

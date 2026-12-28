# Nimi Install Gateway

This Cloudflare Worker serves the Runtime install script and verified update metadata at `install.nimi.ai`. For the Nimi desktop installer, go to [Download Nimi](https://nimi.ai/download). For publishing an independent App, follow the [App release guide](https://docs.nimi.ai/ship/).

## Choose the endpoint

All routes accept `GET` only. Other methods return `405` even for cached entries.

| Path | Response |
| --- | --- |
| `/` or `/install.sh` | Runtime install script bundled with the Worker |
| `/healthz` | Worker availability |
| `/runtime/latest.json` | Latest verified stable Runtime release tagged `runtime/v<SemVer>` |
| `/nimi/v2/{channel}/{target}/latest.json` | Signed product update for a `stable` or `beta` channel on `macos-arm64` or `windows-amd64` |

## Diagnose missing or rejected releases

The Runtime feed excludes Desktop, product and other component tags. It requires every target binary and `checksums.txt`, with digests matching the GitHub assets. No qualifying release returns `404 RUNTIME_RELEASE_NOT_FOUND`. Upstream fetch errors return `502`.

The unversioned product route always returns `404 UPDATE_RELEASE_NOT_FOUND`, even for cached releases. The gateway excludes authenticated v1 releases from v2 discovery.

The v2 product feed checks immutable `nimi/v<SemVer>` releases for publisher signature, release identity, target, freshness and asset metadata. A failed check stops the response without selecting an older release. Missing releases return `404`. Missing trust configuration returns `503`. Check the feed itself even when `/healthz` responds.

## Architecture

```text
src/
├── index.mjs                 # Worker routes, method validation, and response cache
├── release-feed.mjs          # GitHub release discovery and Runtime manifests
└── product-release-feed.mjs  # Signed Nimi product update manifests
```

- Release data sourced from GitHub API.
- Caching via Cloudflare Cache API.
- Checksum validation required for all served artifacts.

## Development

```bash
pnpm -C apps/install-gateway run test
pnpm -C apps/install-gateway run build # copies scripts/install.sh to dist/assets/install.sh
```

## Deployment

Run `.github/workflows/deploy-install-gateway.yml` from `main` with an exact SHA already on that branch. Build and deployment tooling use the same SHA. Before deployment, restrict the `install-gateway-production` environment to `main` and configure its required reviewers. Its build runner installs, tests, copies the install script and bundles the Worker without production secrets. A separate runner receives that run's immutable artifact ID, validates a configuration limited to this Worker's current fields, and prepares pinned Wrangler `4.127.1` without credentials. Only the secret-sync and version-publication steps receive `CLOUDFLARE_WORKERS_API_TOKEN`; the optional GitHub release credential is confined to secret-sync.

Publication uploads the prebuilt version with `--no-bundle --keep-vars`, then deploys that exact version at 100%. It does not reconcile Routes or Custom Domains, so the existing `install.nimi.ai` connection remains unchanged and a token scoped to the existing Worker can be used. Initial connection changes are a separate owner operation. The Pages workflow uses a different token. Routine publication does not change Beta/stable channel metadata or publish product releases.

For local owner-operated deployment, the existing command is:

```bash
pnpm -C apps/install-gateway run deploy
```

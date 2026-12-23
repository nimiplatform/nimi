# Nimi Hosted Web

This Cloudflare Worker serves reviewed static Apps at `https://<slug>.nimi.xyz`. It also supplies the public App directory and storefront images. If you are publishing **your own App**, start with the [Web release guide](https://docs.nimi.ai/ship/web-and-mobile). The infrastructure below is for Nimi operators.

## Follow a launch

1. A visitor opens `nimi.ai/apps/<slug>`. The [public site](../web/README.md) reads the Storefront v2 catalog through the `APP_HOST` binding to `catalog.internal`. Routes under `/.well-known/nimi-apps` provide the product list, `/home` and `/<slug>` with revision and ETag checks. Approved images and WebP renditions are available at `https://media.nimi.ai/<app_id>/<filename>` subject to visibility and suspension.
2. Launching a published App opens its own origin. A Registry-synced D1 record selects the immutable ZIP32 release in R2. The App and the catalog presentation can change independently.
3. Cloudflare `HTMLRewriter` adds the JSON bootstrap `#nimi-shell-bootstrap`, the blocking `/__nimi/shell/<version>/shell-preload.js` for tunnels, and `/__nimi/shell/<version>/shell.js` to HTML responses. Opening partner management loads `agent-center.js` from that same version. The archive stays unchanged and cannot contain `__nimi/**` or `_releases/**/*.html`.
4. To use Nimi AI, the browser establishes a separate authorized connection to the user's PC. Check that connection separately from delivery of the page and scripts.

Apps using shared WebAssembly memory (`SharedArrayBuffer`, `AudioWorklet`, or multi-threaded WASM) declare `cross_origin_isolation: true` in `nimi.app.yaml`. Published releases record that flag in `nimi-web-bundle.json` and D1 `releases.cross_origin_isolation`, and responses then include `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, and `Cross-Origin-Resource-Policy: same-origin`.

## Key Files

| File | Responsibility |
| :--- | :--- |
| `worker.mjs` | Main Cloudflare Worker request router (hosted apps, `media.nimi.ai`, `APP_HOST` storefront endpoints, suspension/visibility enforcement) |
| `shell-bootstrap.mjs` | `HTMLRewriter` injection of `#nimi-shell-bootstrap` and versioned `/__nimi/shell/<version>/*` scripts |
| `storefront-api-v2.mjs` | Storefront v2 catalog read handlers |
| `storefront-publish-v2.mjs` | Atomic v2 storefront verification, media upload, and revision activation |
| `configure.mjs` | Generates Wrangler configuration from environment variables |
| `publish.mjs` | Release publication and platform shell rollout CLI (`shell-publish`, `shell-promote`, `shell-rollback`, `shell-clear-canary`) |
| `schema.sql` | Canonical D1 schema for fresh deployments |
| `migrate-platform-shell-agent-center.sql` | One-off D1 migration for legacy two-script `platform_shell_state` tables |

## Local Development & Testing

Run the focused gateway, storefront, and release tests from the repository root (uses local Miniflare/`workerd`, D1, and R2):

```bash
pnpm --filter @nimiplatform/hosted-web test
```

Local tests verify gateway routing, HTMLRewriter injection, policy/suspension checks, and publication logic. Production DNS, Registry source admission, personal account confirmation, and primary PC Runtime connectivity are separate acceptance prerequisites.

## Provisioning, Publishing & Rollout

See [`DEPLOYMENT.md`](DEPLOYMENT.md) for one-time Cloudflare/D1/R2/DNS provisioning, Storefront v2 and App release publication, rollback, and Platform Shell rollout/migration commands.

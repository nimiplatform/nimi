# Testing Strategy & Reference

Start with the user action or public API that changed. Pick the closest check below, then expand to other consumers if they share the affected behavior. Run workspace commands from the repository root unless a row names another directory.

For a tutorial, follow the published steps from a clean project. For an app, record the version, platform, entry point and observed result. Distinguish a passing build, a simulated response and a real model call in your pull request.

## 1. Component Verification Matrix

| Changed Component | Immediate Verification Command | Expanded Scope (When Needed) |
| :--- | :--- | :--- |
| **Runtime (Go)** | `go test ./...` inside the affected `runtime/` subpackage | `pnpm test:runtime:go`, `pnpm check:runtime-golangci-lint`, `pnpm check:runtime-govulncheck` |
| **Runtime (Python helpers)** | `pnpm test:runtime:python` | Included in `pnpm test:full` and `pnpm pre-release` |
| **Cognition (Go)** | `cd nimi-cognition && go test ./...` (or `pnpm --filter @nimiplatform/cognition test`) | `pnpm check:cognition-golangci-lint` |
| **TypeScript SDK** | `pnpm --filter @nimiplatform/sdk test` | `pnpm --filter @nimiplatform/sdk build`, `pnpm check:sdks-conformance-typed-core`, `pnpm check:sdk-vnext-public-surface-smoke` |
| **Vercel AI Adapter** | `pnpm --filter @nimiplatform/sdk-adapter-vercel-ai test` | `pnpm test:sdks-adapters:upstream` |
| **App Shell** | `pnpm --filter @nimiplatform/app-shell test` | `pnpm --filter @nimiplatform/app-shell typecheck` & `pnpm --filter @nimiplatform/app-shell build` |
| **Kit (UI & Shell)** | `pnpm --filter @nimiplatform/kit test` | `pnpm check:nimi-kit`, `pnpm test:kit:native` (Rust/NAPI crates) |
| **Shared Home / Storefront UI** | `pnpm --filter @nimiplatform/home-shell-ui test` & `pnpm --filter @nimiplatform/storefront-ui test` | `pnpm --filter @nimiplatform/home-shell-ui typecheck` & `pnpm --filter @nimiplatform/storefront-ui typecheck` |
| **Desktop Host** | `pnpm --filter @nimiplatform/desktop i18n:check` | `pnpm --filter @nimiplatform/desktop test` & `pnpm --filter @nimiplatform/desktop typecheck` |
| **Harness** | `pnpm --filter @nimiplatform/harness test` | `pnpm --filter @nimiplatform/harness typecheck` & [native packaging](apps/harness/README.md#native-packaging--release-preflight) |
| **Lab** | `pnpm --filter @nimiplatform/lab check` | `pnpm --filter @nimiplatform/lab typecheck` & `pnpm --filter @nimiplatform/lab build` |
| **Account Web & Portal (`apps/web`)** | `pnpm --filter @nimiplatform/web typecheck` | `pnpm --filter @nimiplatform/web test` & `pnpm --filter @nimiplatform/web build` |
| **Hosted Web (`apps/hosted-web`)** | `pnpm --filter @nimiplatform/hosted-web test` | Review Cloudflare Worker policy and bundle validation |
| **Install Gateway (`apps/install-gateway`)** | `pnpm --filter @nimiplatform/install-gateway test` | `pnpm build:install-gateway` |
| **App Tools** | `pnpm --filter @nimiplatform/app-tools test` | `pnpm --filter @nimiplatform/app-tools run test:large-archive` |
| **Examples** | `pnpm check:examples` | `pnpm check:examples:remote` |
| **Docs Engineering Basis & Markdown** | `pnpm check:docs-source` & `pnpm check:markdown` | `node --test scripts/public-entrypoints.test.mjs scripts/docs-source.test.mjs scripts/release-handoff.test.mjs` (official `docs.nimi.ai` site authoring and builds run in `nimi-creative`) |
| **Protocol Buffers** | `pnpm proto:lint` | `pnpm proto:drift-check` & `pnpm proto:breaking` |
| **Canonical Authority** (`.nimi/spec/**`) | `pnpm spec:authority:check` | `pnpm spec:authority:audit` & `pnpm check:nimi-coding-seed-sync` |

---

Test independent Apps such as Zhiyu, Nimi Avatar and Utopia from their own repositories. A successful workspace run here does not cover those Apps.

## 2. Workspace-Wide Suites & Governance Gates

When preparing cross-cutting PRs or verifying branch health:

```bash
# Unit and integration tests across workspace JS/TS packages
pnpm test

# Workspace tests plus repo script tests
pnpm test:workspace:full

# Full suite including Go and Python Runtime tests
pnpm test:full

# Repository-level lint, path hygiene, and license checks
pnpm lint
pnpm check:no-absolute-user-paths
pnpm check:license-file-map

# Full pre-release verification gate (proto, builds, bundle size, tests, Go/Cognition lint, govulncheck, examples)
pnpm pre-release
```

Run `pnpm --filter <pkg> typecheck` for affected packages that declare the script. Type checks are package-specific.

---

## 3. Protocol & Generated Artifact Verification

Protocol Buffers govern the wire format between Runtime and client SDKs:

- **`pnpm proto:breaking`**: Runs wire breaking-change verification against the baseline configured in `scripts/proto-breaking.mjs`.
- **`pnpm proto:generate`** recompiles Go protobuf/gRPC bindings under `runtime/gen/` and syncs `.proto` files into `kit/shell/protected-local/proto/`. Run `pnpm generate:sdks` separately for the TypeScript bindings and `pnpm check:sdks-generators` to verify them.
- **Drift checks** compare projections with their inputs. For shared design changes, `pnpm check:nimi-kit` already includes `pnpm check:nimi-design-artifacts`. The Nimi Coding sync check covers the managed instructions and authoring guide. Use `pnpm spec:authority:check` to validate product authority.

---

## 4. Product Acceptance & Target Platforms

Automated unit tests and type checks verify static and modular behavior, but do not replace real product acceptance:

- **End-to-End Verification**: User journeys that have not been exercised end-to-end on supported product paths remain marked **`NOT-VERIFIED`**.
- **Target Hardware Validation**: Production installers and native `.nimiapp` bundles (`pack --production`) must be verified on the matching target OS and architecture (macOS `arm64` or Windows `x86_64`) to confirm native signatures and OS execution behavior. Packaging itself does not create an OS sandbox.

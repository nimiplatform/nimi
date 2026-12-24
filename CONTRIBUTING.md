# Contributing to Nimi

Choose the project you want to change.

- **Your own app** — Work in your repository. For an AI-assisted workflow, use [Develop with AI](https://docs.nimi.ai/start/develop-with-ai). [Connect an existing project](https://docs.nimi.ai/build/#adopt) or [create a starter](https://docs.nimi.ai/start/create-an-app). Submit public app releases to the [App Registry](https://github.com/nimiplatform/nimi-app-registry).
- **Nimi itself** — Use this guide for Home, Runtime, SDK, App Tools, Kit and features shared across apps. If an app reveals a missing capability, describe the user action, what you tried, and what result another app could reuse.
- **Documentation & public website** — `nimi-creative` authors the public site and `docs.nimi.ai`. This repository owns the original Philosophy and Vision texts, engineering guides, examples, product contracts and [release handoff](scripts/release/handoff/REFRESH.md). [Account Web and portal integration](apps/web/README.md) also live here.
- **A vulnerability** — [Report privately](SECURITY.md) before opening a public discussion.

## 1. Quick Setup

Check the tools for the component you plan to run. For prerequisites and the supported development hosts, see [Local development](LOCAL_DEVELOPMENT.md).

- **Node.js**: `>= 24.24.0 < 25.0.0`
- **pnpm**: `10.34.9` (`packageManager`)
- **Go**: `>= 1.26.12` (for `runtime/` and `nimi-cognition/`)
- **Rust and Cargo** for Desktop Home source development and the native Kit crates. Use the [pinned toolchain](rust-toolchain.toml) and the native linker for your OS.
- **Buf CLI** (optional): for `proto/` schema edits

For a full source checkout, install the dependencies and prepare the workspace from the repository root.

```bash
git clone https://github.com/nimiplatform/nimi.git
cd nimi
pnpm install --frozen-lockfile
pnpm dev:prepare
pnpm --filter @nimiplatform/app-shell build
```

Before launching Home or Runtime, run `pnpm doctor:dev -- --host source --realm official` to check for an active instance. The default official environment uses real account data.

- **Desktop Home + source Runtime**: `pnpm dev:desktop`
- **Runtime (foreground logs)**: `pnpm dev:runtime`
- **Account Web, including Nimi Home Web** — `pnpm dev:web`. For the complete site, follow [portal composition](apps/web/DEPLOYMENT.md#composing--previewing-locally).
- **Engineering documentation** — `pnpm check:docs-source` checks the local engineering references. Maintainers export a snapshot with `pnpm handoff:release` when preparing a handoff.

For full environment setup, first-party App commands, CDP ports, Realm switching, and troubleshooting, see [LOCAL_DEVELOPMENT.md](LOCAL_DEVELOPMENT.md).

---

## 2. Contribution Workflow

1. **Focused PRs**: Keep each pull request scoped to one logical objective. Avoid mixing unrelated refactors with functional changes.
2. **Verify the change.** Pick the commands for the affected package in [TESTING.md](TESTING.md). For a user-facing change, include the steps you tried and the result you observed.
3. **Update developer guidance.** For user-visible or API changes, update affected guides, package READMEs and runnable examples. Maintain the [engineering basis](config/docs-engineering-basis.json) when the sources behind a Docs topic change. Identify affected public pages for the Creative maintainers.
4. **Clean Commits**: Write concise, descriptive commit messages.
5. **DCO**: Commit sign-off enforcement is currently suspended for PRs targeting `main` (`.github/workflows/dco.yml`). PRs targeting any other branch must include a `Signed-off-by` trailer via `git commit -s`; see [DCO](DCO).

---

## 3. Architectural Boundaries

Respect the repository's trust and ownership boundaries:

- **Host & Renderer Isolation**: `apps/desktop` and `apps/web` must never import `runtime/internal/**`. `sdks/` must remain decoupled from Realm and Runtime internals, and `runtime/` must never import `sdks/**` or `apps/**`.
- **Protected App Access**: Ordinary Nimi Apps consume Runtime capabilities through `@nimiplatform/app-shell` and `@nimiplatform/sdk`, never holding provider API keys, Realm JWTs, or direct Realm REST bypasses. Operations fail closed unless admitted by the active protected session and Runtime policy.
- **Cognition Mediation**: `nimi-cognition/` is embedded in-process behind Runtime's typed bridge and is never called directly by Apps.
- **Single Source of Truth**: Protocol Buffers (`proto/`) and canonical authority specifications (`.nimi/spec/**`) govern cross-domain contracts. Never hand-edit generated files. Apply every `AGENTS.md` from the repository root down to the directory you modify.

---

## 4. Testing & CI

CI runs workflows matching the paths touched by your PR. Inspect `.github/workflows/` and PR check results when changing shared contracts.

See [TESTING.md](TESTING.md) for the complete component verification matrix and pre-release checks.

---

## 5. Security Vulnerabilities

Do not report security vulnerabilities through public GitHub issues. Follow the private disclosure instructions in [SECURITY.md](SECURITY.md).

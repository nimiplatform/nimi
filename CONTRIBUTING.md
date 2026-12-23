# Contributing to Nimi

Choose the project you want to change.

- **Your own app** — Work in your repository. [Connect an existing project](https://docs.nimi.ai/build/#adopt) or [create a starter](https://docs.nimi.ai/start/create-an-app). Submit public app releases to the [App Registry](https://github.com/nimiplatform/nimi-app-registry).
- **Nimi itself** — Use this guide for Home, Runtime, SDK, App Tools, Kit and features shared across apps. If an app reveals a missing capability, describe the user action, what you tried, and what result another app could reuse.
- **Documentation & public website** — Official `docs.nimi.ai` and public website authoring are maintained in `nimi-creative`. In this repository, update canonical mother texts (`PHILOSOPHY.md`, `PHILOSOPHY.zh-CN.md`, `VISION.md`, `VISION.zh-CN.md`), `README*.md`, package READMEs, runnable `examples/`, and `.nimi/spec/**` authority or engineering handoff facts (`pnpm check:docs-source`, `pnpm handoff:release`).
- **A vulnerability** — [Report privately](SECURITY.md) before opening a public discussion.

## 1. Quick Setup

Check the tools for the component you plan to run. For prerequisites and the supported development hosts, see [Local development](LOCAL_DEVELOPMENT.md).

- **Node.js**: `>= 24.24.0 < 25.0.0`
- **pnpm**: `10.34.9` (`packageManager`)
- **Go**: `>= 1.26.12` (for `runtime/` and `nimi-cognition/`)
- **Rust** (optional): for `kit/shell/protected-local*` native crates
- **Buf CLI** (optional): for `proto/` schema edits

For a full source checkout, install the dependencies and prepare the workspace from the repository root.

```bash
git clone https://github.com/nimiplatform/nimi.git
cd nimi
pnpm install
pnpm dev:prepare
pnpm build
```

Before launching Home or Runtime, run `pnpm doctor:dev -- --host source --realm official` to check for an active instance. The default official environment uses real account data.

- **Desktop Home + source Runtime**: `pnpm dev:desktop`
- **Runtime (foreground logs)**: `pnpm dev:runtime`
- **Web Portal & Nimi Home Web**: `pnpm dev:web`
- **Engineering docs & release facts handoff**: `pnpm check:docs-source` / `pnpm handoff:release`

For full environment setup, first-party App commands, CDP ports, Realm switching, and troubleshooting, see [LOCAL_DEVELOPMENT.md](LOCAL_DEVELOPMENT.md).

---

## 2. Contribution Workflow

1. **Focused PRs**: Keep each pull request scoped to one logical objective. Avoid mixing unrelated refactors with functional changes.
2. **Verify the change.** Pick the commands for the affected package in [TESTING.md](TESTING.md). For a user-facing change, include the steps you tried and the result you observed.
3. **Documentation & Engineering Facts Parity**: Update matching root guides (`README*.md`, `PHILOSOPHY*.md`, `VISION*.md`), package READMEs, runnable `examples/`, or `config/docs-engineering-basis.json` whenever user-visible behavior or public APIs change so `pnpm check:docs-source` and `pnpm handoff:release` flag downstream `docs.nimi.ai` updates accurately.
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

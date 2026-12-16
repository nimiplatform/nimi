<!-- nimi-docs: {"authority":[],"sources":["package.json",".nimi/methodology/authority-authoring.yaml","scripts/check-docs-source.mjs","scripts/lib/docs-source.mjs"]} -->

# Nimi Coding for contributors

Use `@nimiplatform/nimi-coding` when you are tracing a Nimi product decision to its source, checking a change in `.nimi/spec/**` or finding the code that depends on it. Run commands from the Nimi repository root.

**Building your own App?** Use [App Tools](/reference/cli). [Adopting an existing App](/build/#adopt) requires a project-local `@nimiplatform/nimi-coding` dependency and an explicit `init --adopt` step. You can build your App without editing Nimi’s specifications.

## Installation and Invocation

This repository pins **`@nimiplatform/nimi-coding@0.7.1`** in root `devDependencies`. Always invoke the project-local binary from the repository root with `pnpm exec nimicoding`—never rely on a globally installed `nimicoding` binary in `PATH`:

```bash
pnpm exec nimicoding --version
# 0.7.1

pnpm exec nimicoding doctor
pnpm exec nimicoding sync --check
```

Repository scripts wrap the most common checks in root `package.json`:

- `pnpm nimicoding:sync` — Check whether managed files match the installed version. Preview updates with `pnpm exec nimicoding sync --dry-run`.
- `pnpm nimicoding:doctor` — Verify local CLI and repository layout compatibility.
- `pnpm spec:authority:check` / `pnpm spec:authority:compile` / `pnpm spec:authority:audit` / `pnpm spec:authority:review --base origin/main` — Validate, compile, audit, and review `.nimi/spec`.

Only root `AGENTS.md` carries the managed Nimi Coding block (`<!-- nimicoding:managed:agents:start -->`).

## Specification and Configuration Layout

| Path | Role |
| --- | --- |
| `.nimi/spec/**/*.authority.{yaml,md}` | Canonical product authority (`nimicoding.authority/v2`) |
| `.nimi/config/**` | Repository-owned Nimi Coding scope bindings and host config |
| `.nimi/methodology/authority-authoring.yaml` | Managed authoring methodology guide read on demand before editing specs |
| `.nimi/local/**` | Derived verification outputs and local cache (git-ignored; never authoritative) |
| `config/**` | Non-authoritative machine tables and codegen inputs (outside Nimi Coding config) |

## Minimal `nimicoding.authority/v2` Example

Canonical YAML containers declare `format: nimicoding.authority/v2`, optional file-level default `owner` and `scope`, and closed `definition` / `rule` units:

```yaml
format: nimicoding.authority/v2
owner: team.example
scope: api.orders
units:
  - id: definition.order-session
    kind: definition
    title: Order session
    meaning: Authenticated request identity required to create orders.
  - id: rule.order-require-session
    kind: rule
    title: Reject anonymous orders
    modality: must_not
    statement: Order creation succeeds without an authenticated session.
    condition: Always.
    failure: Reject order creation fail-closed.
    relations:
      - type: applies_to
        target: definition.order-session
```

Active rules must target at least one active definition via `applies_to`, use `modality: must | must_not`, and keep all text fields single-line trimmed Unicode.

## Authority Maintenance and Bounded Code Queries

1. **Discover & inspect**: Run `authority discover` when an ID is unknown, then read declared outgoing context with `authority query` or `authority context`.
2. **Edit, format, and validate**: After editing `.nimi/spec/**`, run `pnpm exec nimicoding authority fmt <changed-file>` on every changed file, then `pnpm exec nimicoding authority check .nimi/spec` across the complete corpus.
3. **Inspect code bindings**: Use `code authority` to query standalone physical `@nimi-authority` / `@nimi-deprecated` markers across tracked TypeScript, TSX, Go, Python, and Rust files, and `code context` for root-direct static outbound TypeScript/TSX symbol dependencies.
4. **Assess blast radius**: Run `authority diff`, `authority impact`, and `authority change-candidates` with explicit budgets before merging semantic changes.

See the [Nimi Coding CLI Reference](/nimicoding/cli-reference) for exact signatures, required budget flags, and copy-pasteable examples for all 24 subcommands.

## Source Basis

- [`nimi-coding/README.md`](https://github.com/nimiplatform/nimi-coding/blob/main/README.md)
- [`package.json`](https://github.com/nimiplatform/nimi/blob/main/package.json)
- [`.nimi/methodology/authority-authoring.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/methodology/authority-authoring.yaml)

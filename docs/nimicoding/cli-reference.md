<!-- nimi-docs: {"authority":[],"sources":["package.json",".nimi/methodology/authority-authoring.yaml","scripts/check-docs-source.mjs","scripts/lib/docs-source.mjs"]} -->

# Nimi Coding CLI Reference

Run `pnpm exec nimicoding` from the repository root with `@nimiplatform/nimi-coding@0.7.1`. To trace an unfamiliar term, start with `authority discover`. With an exact ID, use `authority query` or `authority context`. To check changes to the product specification, use `authority fmt` for each file and `authority check` on the complete corpus.

Commands that limit results require positive budgets (`--max-bytes`, `--max-units`, `--max-edges`, `--max-candidates` or `--max-files` as indicated). Check the exit code and JSON status before using a result. If a command exceeds its budget, narrow the query or adjust the limit.

## 1. Write and validate specifications (3 commands)

```bash
pnpm exec nimicoding authority fmt <file> [--check] [--json]
pnpm exec nimicoding authority check <path> [--scope-bindings <file>] [--json]
pnpm exec nimicoding authority compile <path> [--json]
```

Example:

```bash
pnpm exec nimicoding authority fmt .nimi/spec/platform/core-protocol.authority.yaml
pnpm exec nimicoding authority check .nimi/spec --scope-bindings .nimi/config/authority-scope-bindings.yaml --json
pnpm exec nimicoding authority compile .nimi/spec --json
```

## 2. Corpus inspection: anchors, consumers, closed sets, and terms (4 commands)

```bash
pnpm exec nimicoding authority anchors <repository-path> --spec <corpus-path> \
  [--scope-bindings <file>] [--embedded-paths] \
  --max-units <int> --max-anchors <int> --max-bytes <int> [--json]

pnpm exec nimicoding authority consumers <repository-path> --spec <corpus-path> \
  [--external-root <scheme>=<path>]... \
  --max-files <int> --max-refs <int> --max-bytes <int> [--json]

pnpm exec nimicoding authority closed-sets <repository-path> --spec <corpus-path> \
  --max-units <int> --max-sets <int> --max-bytes <int> [--json]

pnpm exec nimicoding authority terms <repository-path> --spec <corpus-path> \
  [--term <t>] [--code] \
  --max-units <int> --max-terms <int> --max-bytes <int> [--json]
```

Example:

```bash
pnpm exec nimicoding authority anchors . --spec .nimi/spec \
  --scope-bindings .nimi/config/authority-scope-bindings.yaml \
  --max-units 5000 --max-anchors 20000 --max-bytes 4194304 --json
```

Anchor lexical grammar inspects active `statement`, `condition`, `failure`, and `meaning` fields: Class A matches relative file paths ending in `.mjs|.js|.ts|.tsx|.rs|.go|.yaml|.yml|.md|.json|.proto|.ps1`; Class B matches `pnpm <script-name>` excluding pnpm builtins; Class C (`--embedded-paths`) scans embedded repo-relative paths rooted at tracked top-level segments or `.nimi`.

## 3. Discovery and context retrieval (3 commands)

```bash
pnpm exec nimicoding authority discover <path> <query> \
  [--kind <definition|rule>] [--owner <exact-owner>] [--scope <exact-scope>] \
  [--lifecycle <active|removed>] \
  --max-candidates <int> --max-snippet-terms <int> --max-bytes <int> \
  [--preview-direction <incoming|outgoing|both> --relations <csv> --max-edges <int>] [--json]

pnpm exec nimicoding authority query <path> <id> --max-bytes <int> [--json]

pnpm exec nimicoding authority context <path> <id> --max-units <int> --max-bytes <int> [--json]
```

Example:

```bash
pnpm exec nimicoding authority discover .nimi/spec "remote access" \
  --max-candidates 10 --max-snippet-terms 24 --max-bytes 131072 --json

pnpm exec nimicoding authority context .nimi/spec \
  rule.nimi.platform.core-protocol.p-arch-001a \
  --max-units 20 --max-bytes 65536 --json
```

## 4. Relationship and graph navigation (3 commands)

```bash
pnpm exec nimicoding authority refs <path> <id> \
  --direction <incoming|outgoing|both> --relations <csv> \
  --max-units <int> --max-edges <int> --max-bytes <int> [--json]

pnpm exec nimicoding authority path <path> <from-id> <to-id> \
  --traversal <directed|incidence> --relations <csv> \
  --max-hops <int> --max-units <int> --max-edges <int> --max-bytes <int> [--json]

pnpm exec nimicoding authority subgraph <path> <id> \
  --direction <incoming|outgoing|both> --relations <csv> \
  --depth <int> --max-units <int> --max-edges <int> --max-bytes <int> [--json]
```

Example:

```bash
pnpm exec nimicoding authority refs .nimi/spec \
  definition.nimi.platform.core-protocol.app-operation-contract \
  --direction incoming --relations applies_to \
  --max-units 200 --max-edges 200 --max-bytes 262144 --json
```

## 5. Change impact, audit, and review (5 commands)

```bash
pnpm exec nimicoding authority change-candidates <before-path> <after-path> \
  --channels <csv> --max-candidates <int> --max-reasons <int> --max-bytes <int> [--json]

pnpm exec nimicoding authority diff <before-path> <after-path> --max-bytes <int> [--json]

pnpm exec nimicoding authority impact <before-path> <after-path> --max-bytes <int> [--json]

pnpm exec nimicoding authority audit <path> --bindings <file> \
  --max-units <int> --max-edges <int> --max-bytes <int> [--json|--sarif]

pnpm exec nimicoding authority review <repository-path> --base <git-ref> --bindings <file> \
  --max-units <int> --max-edges <int> --max-bytes <int> [--json]
```

Example:

```bash
pnpm exec nimicoding authority review . --base origin/main \
  --bindings .nimi/config/authority-verifiers.yaml \
  --max-units 5000 --max-edges 50000 --max-bytes 33554432 --json
```

## 6. Bounded code navigation (2 commands)

```bash
pnpm exec nimicoding code context <repo-relative-.ts-or-.tsx-path> \
  --repo <exact-git-worktree-root> --symbol <top-level-identifier> \
  --tsconfig <repo-relative-tsconfig> --max-bytes <int>=512

pnpm exec nimicoding code authority --repo <exact-git-worktree-root> \
  (--authority <exact-id> | --source <tracked-path> | --audit) \
  --max-files <int> --max-bytes <int>=512
```

Examples:

```bash
pnpm exec nimicoding code context sdks/typescript/types/errors.ts \
  --repo . --symbol createNimiError \
  --tsconfig sdks/typescript/tsconfig.json --max-bytes 32768

pnpm exec nimicoding code authority --repo . \
  --authority rule.nimi.platform.app-ecosystem.p-appacc-002 \
  --max-files 20000 --max-bytes 268435456
```

`code authority` scans standalone physical comment lines across tracked `.ts`, `.tsx`, `.go`, `.rs`, and `.py` files (`// @nimi-authority: <exact-id>` / `// @nimi-deprecated: <exact-id>`, or `# ...` in Python).

## 7. Host surface lifecycle (4 commands)

```bash
pnpm exec nimicoding start [--yes]
pnpm exec nimicoding sync [--apply|--check|--dry-run] [--json]
pnpm exec nimicoding clear [--yes]
pnpm exec nimicoding doctor [--verbose|--json]
```

- `start`: Initializes Nimi Coding managed files in a repository.
- `sync`: Checks (`--check`), previews (`--dry-run`), or restores (`--apply`) managed surfaces such as the `AGENTS.md` managed block and `.nimi/methodology/authority-authoring.yaml`.
- `doctor`: Checks compatibility between the pinned CLI version and repository layout.
- `clear`: Removes Nimi Coding managed surfaces from a repository.

## Repository docs source check (monorepo contributors)

In this monorepo, contributors also run `pnpm check:docs-source` (or `pnpm check:docs-source -- --changed-from <40-char-sha>`) to validate `## Source Basis` repository links, VitePress `<<<` snippet includes, and `<!-- nimi-docs: ... -->` authority/source bindings across EN and ZH docs.

## Source Basis

- [`nimi-coding/README.md`](https://github.com/nimiplatform/nimi-coding/blob/main/README.md)
- [`package.json`](https://github.com/nimiplatform/nimi/blob/main/package.json)
- [`.nimi/methodology/authority-authoring.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/methodology/authority-authoring.yaml)
- [`scripts/check-docs-source.mjs`](https://github.com/nimiplatform/nimi/blob/main/scripts/check-docs-source.mjs)

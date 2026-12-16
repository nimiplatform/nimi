<!-- nimi-docs: {"authority":[],"sources":["package.json",".nimi/methodology/authority-authoring.yaml","scripts/check-docs-source.mjs","scripts/lib/docs-source.mjs"]} -->

# Nimi Coding CLI 参考

下列命令使用仓库本地的 `@nimiplatform/nimi-coding@0.7.1`，在仓库根目录以 `pnpm exec nimicoding` 调用。查陌生术语从 `authority discover` 开始。已知精确 ID 就用 `authority query` 或 `authority context`。修改产品规范后，逐个文件执行 `authority fmt`，再对完整规范目录执行 `authority check`。

命令要求的查询上限（`--max-bytes`、`--max-units`、`--max-edges`、`--max-candidates` 或 `--max-files`）必须是正整数。使用结果前同时检查退出码和 JSON 状态。超出上限时缩小查询范围或调整参数。

## 1. 编写与校验规范（3 个命令）

```bash
pnpm exec nimicoding authority fmt <file> [--check] [--json]
pnpm exec nimicoding authority check <path> [--scope-bindings <file>] [--json]
pnpm exec nimicoding authority compile <path> [--json]
```

示例：

```bash
pnpm exec nimicoding authority fmt .nimi/spec/platform/core-protocol.authority.yaml
pnpm exec nimicoding authority check .nimi/spec --scope-bindings .nimi/config/authority-scope-bindings.yaml --json
pnpm exec nimicoding authority compile .nimi/spec --json
```

## 2. 语料检视：锚点、消费方、封闭集与术语（4 个命令）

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

示例：

```bash
pnpm exec nimicoding authority anchors . --spec .nimi/spec \
  --scope-bindings .nimi/config/authority-scope-bindings.yaml \
  --max-units 5000 --max-anchors 20000 --max-bytes 4194304 --json
```

锚点词法规则作用于活跃单元的 `statement`、`condition`、`failure` 和 `meaning` 字段：A 类匹配以 `.mjs|.js|.ts|.tsx|.rs|.go|.yaml|.yml|.md|.json|.proto|.ps1` 结尾的相对文件路径；B 类匹配排除 pnpm 内置子命令后的 `pnpm <script-name>`；C 类（开启 `--embedded-paths`）匹配以 Git 跟踪顶层目录或 `.nimi` 开头的嵌入式路径。

## 3. 检索与上下文读取（3 个命令）

```bash
pnpm exec nimicoding authority discover <path> <query> \
  [--kind <definition|rule>] [--owner <exact-owner>] [--scope <exact-scope>] \
  [--lifecycle <active|removed>] \
  --max-candidates <int> --max-snippet-terms <int> --max-bytes <int> \
  [--preview-direction <incoming|outgoing|both> --relations <csv> --max-edges <int>] [--json]

pnpm exec nimicoding authority query <path> <id> --max-bytes <int> [--json]

pnpm exec nimicoding authority context <path> <id> --max-units <int> --max-bytes <int> [--json]
```

示例：

```bash
pnpm exec nimicoding authority discover .nimi/spec "remote access" \
  --max-candidates 10 --max-snippet-terms 24 --max-bytes 131072 --json

pnpm exec nimicoding authority context .nimi/spec \
  rule.nimi.platform.core-protocol.p-arch-001a \
  --max-units 20 --max-bytes 65536 --json
```

## 4. 关系与图导航（3 个命令）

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

示例：

```bash
pnpm exec nimicoding authority refs .nimi/spec \
  definition.nimi.platform.core-protocol.app-operation-contract \
  --direction incoming --relations applies_to \
  --max-units 200 --max-edges 200 --max-bytes 262144 --json
```

## 5. 变更影响、审计与评审（5 个命令）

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

示例：

```bash
pnpm exec nimicoding authority review . --base origin/main \
  --bindings .nimi/config/authority-verifiers.yaml \
  --max-units 5000 --max-edges 50000 --max-bytes 33554432 --json
```

## 6. 有界代码导航（2 个命令）

```bash
pnpm exec nimicoding code context <repo-relative-.ts-or-.tsx-path> \
  --repo <exact-git-worktree-root> --symbol <top-level-identifier> \
  --tsconfig <repo-relative-tsconfig> --max-bytes <int>=512

pnpm exec nimicoding code authority --repo <exact-git-worktree-root> \
  (--authority <exact-id> | --source <tracked-path> | --audit) \
  --max-files <int> --max-bytes <int>=512
```

示例：

```bash
pnpm exec nimicoding code context sdks/typescript/types/errors.ts \
  --repo . --symbol createNimiError \
  --tsconfig sdks/typescript/tsconfig.json --max-bytes 32768

pnpm exec nimicoding code authority --repo . \
  --authority rule.nimi.platform.app-ecosystem.p-appacc-002 \
  --max-files 20000 --max-bytes 268435456
```

`code authority` 扫描 Git 跟踪的 `.ts`、`.tsx`、`.go`、`.rs` 和 `.py` 文件中的独立物理注释行（`// @nimi-authority: <exact-id>` / `// @nimi-deprecated: <exact-id>`，Python 使用 `#` 前缀）。

## 7. 宿主托管面生命周期（4 个命令）

```bash
pnpm exec nimicoding start [--yes]
pnpm exec nimicoding sync [--apply|--check|--dry-run] [--json]
pnpm exec nimicoding clear [--yes]
pnpm exec nimicoding doctor [--verbose|--json]
```

- `start`：在仓库中初始化 Nimi Coding 托管文件。
- `sync`：检查（`--check`）、预览（`--dry-run`）或恢复（`--apply`）`AGENTS.md` 托管区块与 `.nimi/methodology/authority-authoring.yaml` 等托管文件。
- `doctor`：检查项目锁定 CLI 版本与当前仓库布局的兼容性。
- `clear`：移除仓库中的 Nimi Coding 托管文件。

## 仓库文档源检查（Monorepo 贡献者）

在本仓库修改文档后，可运行 `pnpm check:docs-source`（或附带 `-- --changed-from <40位SHA>`）校验中英文页面的 `## Source Basis` 仓库路径、`<<<` 代码片段引用以及 `<!-- nimi-docs: ... -->` 绑定一致性。

## Source Basis

- [`nimi-coding/README.md`](https://github.com/nimiplatform/nimi-coding/blob/main/README.md)
- [`package.json`](https://github.com/nimiplatform/nimi/blob/main/package.json)
- [`.nimi/methodology/authority-authoring.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/methodology/authority-authoring.yaml)
- [`scripts/check-docs-source.mjs`](https://github.com/nimiplatform/nimi/blob/main/scripts/check-docs-source.mjs)

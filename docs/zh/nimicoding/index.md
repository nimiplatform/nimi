<!-- nimi-docs: {"authority":[],"sources":["package.json",".nimi/methodology/authority-authoring.yaml","scripts/check-docs-source.mjs","scripts/lib/docs-source.mjs"]} -->

# Nimi Coding 贡献者指南

要追溯 Nimi 的产品决策、检查 `.nimi/spec/**` 下的规范改动，或定位依赖这些规则的代码，可以使用 `@nimiplatform/nimi-coding`。在 Nimi 主仓根目录执行下列命令。

**开发自己的应用？** 请用 [App Tools](/zh/reference/cli)。[接入已有项目](/zh/build/#adopt)需要在项目内安装 `@nimiplatform/nimi-coding` 并显式执行 `init --adopt`，无需修改 Nimi 主仓规范。

## 安装与调用方式

当前仓库在根目录 `package.json` 的 `devDependencies` 中锁定 **`@nimiplatform/nimi-coding@0.7.1`**。请始终在仓库根目录通过 `pnpm exec nimicoding` 调用项目本地版本，不要依赖全局 `PATH` 中的 `nimicoding`：

```bash
pnpm exec nimicoding --version
# 0.7.1

pnpm exec nimicoding doctor
pnpm exec nimicoding sync --check
```

仓库根目录 `package.json` 已封装常用脚本：

- `pnpm nimicoding:sync` — 检查托管文件是否与已安装版本一致。用 `pnpm exec nimicoding sync --dry-run` 预览改动。
- `pnpm nimicoding:doctor` — 检查本地 CLI 与仓库结构兼容性。
- `pnpm spec:authority:check` / `pnpm spec:authority:compile` / `pnpm spec:authority:audit` / `pnpm spec:authority:review --base origin/main` — 对 `.nimi/spec` 执行校验、编译、审计与评审。

本仓库仅在根目录 `AGENTS.md` 中维护 `<!-- nimicoding:managed:agents:start -->` 托管区块。

## 目录职责边界

| 路径 | 职责范围 |
| --- | --- |
| `.nimi/spec/**/*.authority.{yaml,md}` | 唯一权威产品规范（`nimicoding.authority/v2`） |
| `.nimi/config/**` | 仓库自有的 Nimi Coding 作用域绑定与宿主配置 |
| `.nimi/methodology/authority-authoring.yaml` | 权威规范编写方法论指南（编辑规范前按需查阅） |
| `.nimi/local/**` | 本地校验产物与缓存（已忽略进 Git，不具备权威效力） |
| `config/**` | 应用与代码生成器的静态配置表（不属于 Nimi Coding 配置） |

## 最小 `nimicoding.authority/v2` 示例

规范 YAML 容器声明 `format: nimicoding.authority/v2`、可选文件级默认 `owner` / `scope`，以及封闭的 `definition` / `rule` 单元：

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

活跃规则必须通过 `applies_to` 关联至少一个活跃定义，使用 `modality: must | must_not`，且所有文本字段均需为去首尾空白的单行 Unicode 字符串。

## 日常维护与受限代码查询

1. **检索与读取上下文**：不确定 ID 时先执行 `authority discover`，再通过 `authority query` 或 `authority context` 读取声明的出向依赖。
2. **编辑、格式化与全量校验**：每次修改 `.nimi/spec/**` 后，先对每个改动文件执行 `pnpm exec nimicoding authority fmt <file>`，再对完整语料根目录执行 `pnpm exec nimicoding authority check .nimi/spec`。
3. **代码绑定导航**：用 `code authority` 检索 Git 跟踪的 TypeScript、TSX、Go、Python 和 Rust 源码中的独立物理行标记（`// @nimi-authority: <id>`、`// @nimi-deprecated: <id>`，Python 使用 `#` 前缀）；用 `code context` 获取 TypeScript/TSX 顶层符号的直接静态出向引用。
4. **变更影响分析**：提交语义改动前，带显式预算运行 `authority diff`、`authority impact` 与 `authority change-candidates`。

全部 24 个子命令的精确签名、必填预算参数与可直接复制的命令示例请参阅 [Nimi Coding CLI 参考](/zh/nimicoding/cli-reference)。

## Source Basis

- [`nimi-coding/README.md`](https://github.com/nimiplatform/nimi-coding/blob/main/README.md)
- [`package.json`](https://github.com/nimiplatform/nimi/blob/main/package.json)
- [`.nimi/methodology/authority-authoring.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/methodology/authority-authoring.yaml)

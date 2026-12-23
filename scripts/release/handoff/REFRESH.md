# 长期工程事实交接与复核（Schema v2）

主仓与 `nimi-creative` 独立构建、独立演进，通过版本化工程事实快照协作。主仓输出思想母本、产品发行事实、开发者工具链与示例事实、以及生态目录事实；`nimi-creative` 独立拥有公共网站与 `docs.nimi.ai` 的源码创作、站点构建和阅读体验。

## 主仓导出命令

在已安装工作区依赖的 Nimi 主仓根目录执行：

```sh
pnpm check:docs-source
node --test scripts/docs-source.test.mjs scripts/release-handoff.test.mjs
pnpm handoff:release
```

默认输出至 `.nimi/local/handoffs/web-docs-v1`。常用可选参数：

- `--out <dir>`：指定交接输出目录（须位于 `.nimi/local/handoffs/<name>` 或仓外独立路径）。
- `--domains <csv>`：按需局部导出四类域的子集（默认 `manuscripts,product,developer,ecosystem`），例如仅刷新思想母本与文档依据：`pnpm handoff:release --domains manuscripts,developer --offline`。
- `--installers <dir>`：传入已下载的官方双平台安装包目录，执行完整字节、哈希与内含捆绑 App 检查。
- `--observations <dir>`：传入工程师实测的 `observations.json`，绑定特定版本与 Hosted Shell 的匿名浏览器访问结果。
- `--offline`：离线仓内事实模式，不请求安装网关、npm 或公开目录，远端状态显式标记为 `NOT-VERIFIED`。
- `--skip-starter`：联网核验网关、npm 与目录，但跳过临时目录中的 `pnpm dlx` 脚手架创建与构建。

每次导出生成不可变快照 `snapshots/<id>/`，原子更新顶层 `latest.json` 与 `HANDOFF.md`，并在 `changes.json` 中记录应用、安装包、npm 包、母本摘要与受影响的文档主题（`impactedDocsTopics`）。

## 接收方校验与消费

1. 通过可信渠道核对 `latest.json` 中的 `inventorySha256`，在未改动的快照根目录运行 `node verify.mjs` 校验全部文件 SHA-256、Philosophy 中英章节锚点一致性以及产品更新清单 Ed25519 签名；联网环境可运行 `node verify.mjs --live` 比对实时网关、目录修订和 npm 状态。
2. 四类交付域各自拥有独立 `manifest.json` 与 `domainDigest`：
   - `manuscripts/`：根目录唯一权威母本 `PHILOSOPHY.md`、`PHILOSOPHY.zh-CN.md`、`VISION.md`、`VISION.zh-CN.md`、`README.md`、`README.zh-CN.md`。
   - `product/`：`home.json`、`release-notes.md`、`navigation.json`、`integration-boundary.json`。
   - `developer/`：`toolchain.json`、`models.json`、`docs-basis.json`、`examples-manifest.json`、`examples/**`、`manifest-v2.json`、`skills/nimi-app-lifecycle/**`。
   - `ecosystem/`：`apps.json`、`app-index.json`、`other-projects.json`。
3. 为兼容现有接收脚本，快照内同时保留 `facts/{home,toolchain,models,navigation,website,docs-basis,apps,app-index,other-projects}.json` 同源副本。不要直接执行交接包之外未验证的脚本，也不要将交接目录作为公开静态站点根目录发布。

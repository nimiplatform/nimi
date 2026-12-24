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
- `--base <latest.json>` 指定增量比较基线，默认使用输出目录已有的 `latest.json`。试跑时使用独立输出目录，避免替换正式交接指针。
- `--domains <csv>`：按需局部导出四类域的子集（默认 `manuscripts,product,developer,ecosystem`），例如离线核查思想母本与文档依据时使用 `pnpm handoff:release --domains manuscripts,developer --offline --out .nimi/local/handoffs/review`。其他域的 `inheritedDomains` 指向先前快照，未核验其时效。离线或缺少安装包时，`latest.json` 的 `comparison` 仅为后续比对保留最近一次采集的目录或核验过的安装包，不代表当前可用状态。
- `--installers <dir>`：传入已下载的官方双平台安装包目录，执行完整字节、哈希与内含捆绑 App 检查。
- `--observations <dir>`：传入工程师实测的 `observations.json`，绑定特定版本与 Hosted Shell 的匿名浏览器访问结果。
- `--offline`：离线仓内事实模式，不请求安装网关、npm 或公开目录，远端状态显式标记为 `NOT-VERIFIED`。
- `--skip-starter`：跳过临时目录中的 `pnpm dlx` 脚手架创建与构建。工作区 Skill 与验证器不能据此视为已发布。默认联网导出会在目标 npm 包均核实后验证脚手架，若包内 Skill 与主仓不同，先查明差异再交付。

工程文档主题按最近一次开发者域提交与当前 HEAD 的差异筛选。若本次或上次开发者域含未提交修改、旧快照缺少工作区状态或无法核对基线，则列出全部主题。快照的 `workingTreeModified` 为真时，提交号只标识工作区基线，交接内容按文件摘要复核。

每次导出生成不可变快照 `snapshots/<id>/`，原子更新顶层 `latest.json` 与 `HANDOFF.md`，并在 `changes.json` 中记录应用、安装包、npm 包、母本摘要与受影响的文档主题（`impactedDocsTopics`）。

## 接收方校验与消费

1. 通过可信渠道核对 `latest.json` 中的 `inventorySha256`，在未改动的快照根目录运行 `node verify.mjs` 校验全部文件 SHA-256、Philosophy 中英章节锚点一致性以及产品更新清单 Ed25519 签名；对联网采集的域可运行 `node verify.mjs --live` 比对实时网关、目录修订和 npm 状态。离线快照需重新联网导出。
2. 四类交付域各自拥有独立 `manifest.json` 与 `domainDigest`：
   - `manuscripts/`：根目录唯一权威母本 `PHILOSOPHY.md`、`PHILOSOPHY.zh-CN.md`、`VISION.md`、`VISION.zh-CN.md`，另附工程介绍 `README.md` 和 `README.zh-CN.md`。
   - `product/`：`home.json`、`release-notes.md`、`navigation.json`、`integration-boundary.json`。
   - `developer/`：`toolchain.json`、`models.json`、`docs-basis.json`、`examples-manifest.json`、`examples/**`、`manifest-v2.json`、`skills/nimi-app-lifecycle/**`。
   - `ecosystem/`：`apps.json`、`app-index.json`、`other-projects.json`。
3. 为兼容现有接收脚本，快照内同时保留 `facts/{home,toolchain,models,navigation,website,docs-basis,apps,app-index,other-projects}.json` 同源副本。不要直接执行交接包之外未验证的脚本，也不要将交接目录作为公开静态站点根目录发布。

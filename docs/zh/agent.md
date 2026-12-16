---
sidebar: false
aside: false
description: 面向 AI Coding Agent 的 Nimi 稳定引导入口：四态仓库识别、技能发现顺序、公开包版本基线、任务路由与顶层执行红线。
---

<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-035a","rule.nimi.platform.app-ecosystem.p-scaf-016b"],"sources":["app-tools/skills/nimi-app-lifecycle/SKILL.md","app-tools/bin/nimi-app.mjs","app-tools/package.json","app-tools/README.md"]} -->

# 面向 AI Coding Agent 的 Nimi 引导入口

本页是面向 AI Coding Agent（Claude Code、Codex、Cursor、Antigravity 等）的稳定协议入口，用于评估、新建、适配、迭代、排查或发布 Nimi 应用。

面向开发者的快速提示词与工具链说明请见[用 AI 开发或适配 Nimi 应用](/zh/start/develop-with-ai)。全站机器可读索引：[`/llms.txt`](/llms.txt)。

## 1. 先确认委托权限，再识别仓库状态

**先确认本次委托权限**：只读评估、实施改造、故障修复、维护升级与发布准备具有不同的执行边界。仓库状态只用来判断技术路径，**不自动构成**安装依赖、修改文件、初始化、升级或发布的授权。

在安装任何包或执行命令**之前**，先检查工作目录，并将**项目接入状态**与**本机环境状态**（当前电脑是否已安装 `node_modules`、Node/pnpm、Nimi Home 或模型）区分判断：

| 项目接入状态 | 识别方式 | 下一步动作（在已授权范围内） |
| --- | --- | --- |
| **空目录** | 尚无业务代码，也没有 `nimi.app.yaml` | 按第 2 步获取官方 `nimi-app-lifecycle` 技能，在执行 `nimi-app create` **之前**先读 `references/create.md`。 |
| **已有普通项目（未接入 Nimi）** | 存在业务代码，但既无 `nimi.app.yaml` 也无本地技能 | 按第 2 步获取官方技能，只读评估看 `references/audit.md`，正式接入看 `references/adapt.md`。 |
| **初始化不完整的 Nimi 项目** | 已存在 `nimi.app.yaml`（例如刚跑完 `create` 或上次会话中途中断），**但**缺少 `.agents/skills/nimi-app-lifecycle/SKILL.md` | 若本次为**只读评估**，直接汇报半初始化状态，不安装依赖也不改文件。若**已授权实施**，检查 `package.json`、已安装的 `@nimiplatform/app-tools` 与 `nimi.app.yaml`，按第 2 步定位对应版本的技能，补齐缺失的 `install` / `init` / `sync` 步骤。*（注意：`init --adopt` 接入既有仓库不会新建脚手架锁文件，切勿仅凭是否存在 scaffold lock 判断是否已完成接入。）* |
| **已完成接入的 Nimi 应用** | 同时存在 `nimi.app.yaml` 与 `.agents/skills/nimi-app-lifecycle/SKILL.md` | 优先遵循项目本地的 `AGENTS.md`、本地技能与 `package.json` 已声明的依赖版本。若是刚克隆下来仅缺 `node_modules` 且已授权实施或测试，直接运行 `pnpm install` 恢复依赖（**不要**重新初始化），再执行 `pnpm exec nimi-app check` 检测托管指南是否存在漂移；除非用户明确要求升级，否则**不要**擅自升级 Nimi 依赖。 |

## 2. 按顺序定位官方 `nimi-app-lifecycle` 技能包

所有权威载体选型、v2 清单约束、验收流程与发布门禁，都打包在随版本发布的 15 文件 `nimi-app-lifecycle` 技能中（`SKILL.md` + `references/` 下 14 份专项指南）。**务必在脚手架创建或修改代码前，先读完 `SKILL.md` 与对应任务指南。**

优先读取项目中的 `.agents/skills/nimi-app-lifecycle/SKILL.md`。若仓库已经安装 `@nimiplatform/app-tools`，可用 `pnpm exec nimi-app --help` 查看包内技能路径。各专项指南位于 `SKILL.md` 同级的 `references/` 目录中。

**只读评估**无需安装工具或启动 Nimi Home。若本地没有技能或无法运行已安装的 CLI，直接阅读以下公开文件，跳过 `pnpm dlx`。

- 技能入口：`https://raw.githubusercontent.com/nimiplatform/nimi/main/app-tools/skills/nimi-app-lifecycle/SKILL.md`
- 评估指南：`https://raw.githubusercontent.com/nimiplatform/nimi/main/app-tools/skills/nimi-app-lifecycle/references/audit.md`

**已获准创建或接入项目**且本地没有可用技能时，用以下命令下载指定版本的工具包并查找技能。

```bash
pnpm dlx --package=@nimiplatform/app-tools@0.17.0 nimi-app --help
```

若无法获取对应指南，请说明缺少的文件或网络条件，避免猜测清单、载体或接口。

> **重要区分**：`@nimiplatform/nimi-coding` 是由 `nimi-app init`、`sync`、`check` 在内部自动调用的工程同步工具，用于维护仓库内的托管指南。它**不是**你（AI Coding Agent）的替代品，普通应用开发流程无需手动执行 `nimicoding` 命令。

## 3. 当前公开包与环境基线

以下版本适用于**新建项目、首次接入或用户明确要求升级**的场景（已完成接入的应用在不升级时沿用其既有版本声明）：

| 组件 | 当前公开基线 | 何时需要 |
| --- | --- | --- |
| **Nimi Home** | 公开 Beta `0.3.0`（桌面开发需 `0.3.0-rc.1+`） | 本地桌面/网页联调与实机验收（**只读评估不需要**） |
| **Node.js / pnpm** | Node `>=24.24.0 <25.0.0`，pnpm `10.34.9` | 创建项目、安装依赖与执行工程命令之前（**只读评估不需要**） |
| **`@nimiplatform/app-tools`** | `0.17.0` | `nimi-app` CLI、Vite 插件与内置 `nimi-app-lifecycle` 技能包 |
| **`@nimiplatform/sdk`** | `0.26.0` | 类型化 Runtime 客户端（`shell.scope.client`） |
| **`@nimiplatform/app-shell`** | `0.26.0` | `<nimi-shell>` / Nimi Center 壳层 |
| **`@nimiplatform/kit`** | `0.26.0` | 可选 React 19 基础组件、`native` Electron 宿主辅助与本机 OpenAI 兼容环回桥接 |
| **`@nimiplatform/nimi-coding`** | `0.7.1` | 供 App Tools 在 `init` / `sync` / `check` 时自动调用的开发依赖 |
| **`@nimiplatform/sdk-adapter-vercel-ai`** | `0.10.0` | 可选 Vercel AI SDK 7 适配器 |

## 4. 任务到技能文件与技术文档的路由表

按用户当前目标只阅读对应指南，需要核对精确接口或字段约束时查阅右侧技术文档：

| 用户意图 | `nimi-app-lifecycle` 指南 | 深入技术文档 |
| --- | --- | --- |
| 只读可行性评估 / 工作量判断 | `references/audit.md` | [接入已有项目](/zh/build/) · [AI 能力清单](/zh/reference/capabilities) |
| 从零创建新的 Nimi 应用 | `references/create.md` *（在执行 `create` 前阅读）* | [开始](/zh/start/) · [CLI 参考](/zh/reference/cli) |
| 适配现有 Web / Electron / 开源 / 自托管网站 / Android 项目 | `references/adapt.md` | [接入已有项目](/zh/build/) · [App Shell](/zh/build/app-shell) · [接入 Web](/zh/start/connect-web-app) · [接入 Android](/zh/start/connect-android-app) |
| 扩展 AI 能力、应用互调、MCP 或伙伴协作 | `references/adapt.md` | [SDK 总览](/zh/sdk/) · [多模态媒体](/zh/runtime/multimodal) · [应用协作与活动](/zh/runtime/integrations) · [LocalAgent 与记忆](/zh/runtime/agents-and-memory) · [App 访问权限](/zh/reference/app-access) |
| 排查报错或疑似 Nimi 平台缺口 | `references/platform-gaps.md` | [故障排查](/zh/start/troubleshooting) · [传输、类型与错误](/zh/sdk/transport-and-error) · [错误归属](/zh/reference/error-ownership) |
| 升级 Nimi 包或迁移 v1 清单 | `references/upgrade-platform.md` *（先改依赖范围再 `sync`）* | [App 清单（v2）](/zh/reference/manifest) · [CLI 参考](/zh/reference/cli) |
| 同步适配后的开源分支与上游代码 | `references/sync-upstream.md` | [同步托管文件](/zh/build/#sync) |
| 编写 Home 展示的用户介绍（`NIMI_APP.md`） | `references/introduction.md` | [发布总览](/zh/ship/) |
| 填写 `safety_profile` 与数据安全披露 | `references/safety-declaration.md` | [发布总览](/zh/ship/) · [存储与访问控制](/zh/build/storage-and-access) |
| 真实用户路径验收（桌面、网页、本地 `.nimiapp`） | `references/acceptance.md`、`acceptance-desktop.md`、`acceptance-web.md`、`acceptance-installed.md` | [发布总览](/zh/ship/) · [桌面端（.nimiapp）](/zh/ship/desktop) |
| 准备 Storefront v2 公开商店素材（中英 + 视觉图） | `references/storefront.md` | [App 清单 — Storefront v2](/zh/reference/manifest#storefront-v2) · [发布总览](/zh/ship/#storefront) |
| 打包发布 GitHub Release 与提交 Registry | `references/release.md` | [桌面端（.nimiapp）](/zh/ship/desktop) · [Hosted Web 与移动端](/zh/ship/web-and-mobile) |

## 5. 必须遵守的顶层红线

具体的载体、AST 与打包细则以技能文件和 `nimi-app check` 为准；执行过程中始终守住以下六条边界：

1. **保护原有产品资产**：完整保留现有前端框架、业务账号体系、数据格式、非 AI 服务、原有宿主工具链（除非用户明确授权，否则不把 Tauri 强改 Electron）及开源许可证（`LICENSE`）；适配路径上禁止硬编码模型地址或服务商 API Key。
2. **动手前先区分网页接入形态**：由 App Tools 与 Hosted Web 托管的 `managed-web` 和 `web` 载体依赖宿主/边缘壳层注入，只导入 `@nimiplatform/app-shell`；而**保留自有域名与账号的独立自托管网站**需要直接打包 `@nimiplatform/app-shell/runtime`（详见 [`examples/remote-runtime-web/`](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web) 与 [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)）。改动导入或载体前必须先确认项目属于哪一种形态，切勿混为一谈。
3. **遵守技能规定的执行顺序**：新建应用先读 `references/create.md` 再执行 `nimi-app create`；依赖升级先更新目标版本范围并安装再运行 `nimi-app sync`（见 `references/upgrade-platform.md`）；`nimi-app pack` 必须显式指定模式（`--target <target-id>`、`--aggregate` 或 `--storefront --rev <int>`），并按 `references/acceptance-installed.md` 与 `references/release.md` 区分本地 `.tgz` 验收与 `--production` 发布门禁。
4. **区分静态检查与实机验收**：`nimi-app check` 通过仅证明清单、AST、锁文件与托管指南合规，**不代表真实用户流程与 AI 输出质量已经通过**。所有未在实机上验证的路径必须如实标明 `NOT-VERIFIED`。
5. **遇到平台缺口时隔离推进，不阻断无关工作**：若某项能力命中真正的 Nimi 平台缺口或公开接口缺陷，按 `references/platform-gaps.md` 保留受影响的原有功能与最小复现证据，继续完成不依赖该缺口的其他适配，并明确汇报剩余影响——禁止伪造通过或擅自降级产品要求。
6. **发布前必须获得人工明确授权**：在用户审阅完验收摘要并明确同意之前，禁止推送 Git 发布标签（`v*`、`web-v*`、`storefront-*-v*`）、创建公开 GitHub Release 或向外部 Registry 提交 PR。

## Source Basis

- [`app-tools/skills/nimi-app-lifecycle/SKILL.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/SKILL.md)
- [`app-tools/bin/nimi-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/bin/nimi-app.mjs)
- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)

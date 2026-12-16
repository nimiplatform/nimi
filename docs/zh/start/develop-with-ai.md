<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-035a","rule.nimi.platform.app-ecosystem.p-scaf-016b"],"sources":["app-tools/skills/nimi-app-lifecycle/SKILL.md","app-tools/bin/nimi-app.mjs","app-tools/lib/app-lifecycle-guidance.mjs","app-tools/README.md"]} -->

# 用 AI 开发或适配 Nimi 应用

你不需要先背下 `nimi.app.yaml` 的字段、载体差异或 SDK 接入细节，才能开始做一款 Nimi 应用。只要把你的产品意图和必须保留的边界说清楚，直接交给日常使用的 AI Coding Agent（Claude Code、Codex、Cursor、Antigravity 等）即可。

Nimi 随 `@nimiplatform/app-tools` 发布了配套的生命周期技能包（`nimi-app-lifecycle`）和确定性静态检查（`nimi-app check`）。所有生成的清单、源码、工作流和 SDK 调用都是仓库里的标准代码——你随时可以通过[开发者参考文档](/zh/reference/)亲自审阅、修改或手工维护。

## 从你当前所处的阶段开始

| 你现在的情况 | 直接复制对应提示词 | 此刻需要的前置准备 |
| --- | --- | --- |
| **我有一个想法** —— 从零创建 Nimi 应用 | [1. 从零创建新应用](#create) | 建项目需 Node.js + pnpm；运行需 [Nimi Home](/zh/start/install) |
| **我已有现成软件/开源项目** —— 先评估适不适合接 Nimi | [2. 只读评估接入可行性](#audit) | **无**（无需装包，无需先装 Nimi Home） |
| **我已有现成项目** —— 正式适配接入 Nimi | [3. 适配已有项目](#adapt) | 改代码/检查需 Node.js + pnpm；实机联调需 [Nimi Home](/zh/start/install) |
| **我已有 Nimi 应用** —— 加 AI 能力、应用互调或伙伴协作 | [4. 扩展能力与跨应用协作](#iterate) | 已有初始化完成的 Nimi 应用仓库 |
| **运行或集成出错** —— 定位原因并修复 | [5. 排查问题与归因修复](#troubleshoot) | 复现步骤与实际报错线索 |
| **准备本地安装验收或公开发布** | [6. 验收、打包与发布](#ship) | 本机构建环境或待发布的 GitHub 仓库 |
| **日常维护** —— 升级 Nimi 包或同步上游开源分支 | [快捷任务：升级依赖与同步上游](#upgrade-sync) | 已有 Nimi 应用仓库 |

---

## 场景一：我有一个新想法

### 1. 从零创建新应用 {#create}

在空白目录打开你的 AI Coding Agent，复制下方提示词即可。`/zh/agent` 会引导 Agent 先找到官方 `nimi-app-lifecycle` 技能，再决定合适的项目形态。

<PromptBox label="快速提示词">

```text
请阅读 https://docs.nimi.ai/zh/agent 中的 Nimi 官方开发指南，然后在当前目录帮我创建一款 Nimi 应用。

我的想法是：[描述你想做的软件和最核心的用户体验]

请完成开发，并尽可能在真实环境中验证核心功能。
```

</PromptBox>

::: details 可选：需要提前写明约束时的详细模板
<PromptBox label="详细模板">

```text
请先阅读 https://docs.nimi.ai/zh/agent，并在创建脚手架之前完整阅读官方 nimi-app-lifecycle 创建指南，然后在当前目录从零创建一个 Nimi 应用：

- 产品目标：[描述应用做什么、给谁用]
- 首版必须跑通的核心操作：[例如：粘贴一段文字、流式生成摘要、支持中途取消、保存完整结果、重开应用后能读回]
- 计划使用的终端：[例如：仅桌面端 / 桌面端 + 浏览器]
- 额外约束或偏好：[例如：界面简洁、默认优先本地模型；没有可留空]

遇到重要架构取舍请先说明；完成后跑完检查、构建与测试，告诉我如何在本机跑通真实用户流程，并如实列出未能实机验证的部分。
```

</PromptBox>
:::

---

## 场景二：我已经有现成的软件项目

### 2. 只读评估接入可行性 {#audit}

可以在你自己的仓库，或任何想带入 Nimi 生态的开源项目目录里直接执行。这一步**严格只读，不改文件、不装依赖，也不要求电脑上先安装 Nimi Home**。

<PromptBox label="快速提示词（只读）">

```text
请阅读 https://docs.nimi.ai/zh/agent 中的 Nimi 官方开发指南，对当前仓库做一次严格只读的接入可行性评估。

不要修改文件，不要安装依赖。告诉我哪些功能适合接入 Nimi、哪些原有部分可以保留（界面、账号、存储、非 AI 服务、许可证）、存在哪些真实平台缺口或取舍，以及建议先从哪一个最小可验证场景切入。
```

</PromptBox>

### 3. 适配已有项目 {#adapt}

决定开始接入后，在项目根目录粘贴以下提示词：

<PromptBox label="快速提示词">

```text
请阅读 https://docs.nimi.ai/zh/agent 中的 Nimi 官方开发指南，将当前项目接入 Nimi。

保留原有产品功能、界面、用户数据、账号体系与开源许可证；优先使用 Nimi 提供的公共能力完成适配，并在真实运行中验证核心流程。

我的其他要求（可选）：[例如：先适配字幕转写 / 保留原有本地数据库]
```

</PromptBox>

::: details 可选：复杂仓库的结构化适配模板
<PromptBox label="详细模板">

```text
请阅读 https://docs.nimi.ai/zh/agent，按官方适配指南将当前已有仓库接入 Nimi：

- 优先接入的第一个核心场景：[例如：把字幕转写里手填 API Key 的流程改为调用用户在 Nimi 中选择的语音模型]
- 必须完整保留的部分：[例如：现有界面布局、工程文件格式、撤销与导出、原有登录与非 AI 后端、原项目开源许可证]
- 目标运行端：[例如：先跑通桌面端 / 桌面端 + 浏览器 / 保留自有独立网站]

遇到 Nimi 平台能力缺口时，保留受影响的原有功能与复现证据，继续完成不依赖该缺口的适配工作，并清晰说明剩余问题、影响范围及需要的平台支持；未经确认，不降低原有产品要求或绕过平台边界。跑完检查与测试后，明确区分已实机验证与仍需我确认的部分。
```

</PromptBox>
:::

---

## 场景三：我已经有了一个 Nimi 应用

项目初始化后，仓库内已经有本地的 `AGENTS.md` 和 `.agents/skills/nimi-app-lifecycle/SKILL.md`。如果你的 AI Coding 工具会自动加载 `AGENTS.md` 与项目技能，日常迭代时通常直接描述需求即可，连引导链接都不必重复贴。

### 4. 扩展 AI 能力、应用互调或伙伴协作 {#iterate}

直接用自然语言描述期望的用户结果，不必提前去查能力编号或权限域名称：

<PromptBox label="快速提示词">

```text
请遵循当前项目的 Nimi 开发指南，帮我实现以下需求：

[描述你希望发生的变化，例如：
- 增加带时间戳的录音转写，使用用户在 Nimi 中选择的语音模型
- 把本应用的论文双语 PDF 翻译能力开放给其他授权的 Nimi 应用调用
- 在搜索时调用其他已授权 Nimi 应用的知识库或外部 MCP 工具
- 让用户的 Nimi 伙伴协助整理当前笔记，但不让本应用读取用户的私密聊天记录]
```

</PromptBox>

### 5. 排查问题与归因修复 {#troubleshoot}

把观察到的具体现象直接贴给 AI，让它先归因再动手：

<PromptBox label="快速提示词">

```text
请遵循当前项目的 Nimi 开发指南，帮我定位并解决以下问题：

- 运行环境：[桌面 pnpm dev / 本机已安装的 .nimiapp / Hosted Web / Android]
- 操作步骤、预期结果与实际现象：[...]
- 报错与线索：[粘贴完整报错、reasonCode/traceId、控制台日志或截图描述]

请明确判断根因属于应用自身代码、Nimi 适配配置、本机环境/模型未就绪，还是 Nimi 平台缺口；修复本仓库内的问题，必要时补充回归测试并完成验证。
```

</PromptBox>

### 6. 验收、打包与发布 {#ship}

<PromptBox label="快速提示词">

```text
请遵循当前项目的 Nimi 开发指南，帮我为以下交付目标做好准备：
[本机 .nimiapp 安装测试 / 桌面端 GitHub Release 与 Registry 提交 / Hosted Web 发布 / 公开商店展示页]

请核对 NIMI_APP.md、清单权限、存储与安全声明，跑完所需检查、测试与本地打包，并列出我需要实机确认的流程。在我明确同意前，禁止推送 Git 标签、创建公开 Release 或向外部提交 PR。
```

</PromptBox>

### 快捷任务：升级 Nimi 工具链或同步上游开源仓库 {#upgrade-sync}

::: details 升级 Nimi 依赖包与托管文件
<PromptBox label="升级提示词">

```text
请遵循当前仓库中的 AGENTS.md 与 .agents/skills/nimi-app-lifecycle/references/upgrade-platform.md。

将本项目的 Nimi 相关包与托管文件升级到 [最新兼容公开版本 / 指定目标版本]。先预览依赖与托管文件变更，按指南先更新依赖版本范围再执行同步，完整保留业务代码、许可证、NIMI_APP.md 与历史数据兼容性；完成后运行检查、构建与测试，并说明需要注意的变更或实机验证项。
```

</PromptBox>
:::

::: details 同步上游开源仓库更新
<PromptBox label="同步上游提示词">

```text
请遵循当前仓库中的 AGENTS.md 与 .agents/skills/nimi-app-lifecycle/references/sync-upstream.md。

检查上游仓库 [上游地址或 remote/分支] 的最新提交，先汇总可能影响 Nimi 适配层的冲突与风险，再干净地合并更新，同时完整保留我们的 Nimi 清单、Shell 集成和原项目许可证。完成后复跑检查与测试，并告知需要真机确认的环节。
```

</PromptBox>
:::

---

## 整套工具链是如何协同工作的 {#toolchain}

你不需要手动协调每一个包和脚本，它们各司其职：

```text
你（产品决策者）
  │  提出产品意图、保留边界、实机验收判断、发布授权
  ▼
你的 AI Coding Agent（Claude Code、Codex、Cursor、Antigravity 等）
  │  读取 /zh/agent 与仓库本地 AGENTS.md + .agents/skills/nimi-app-lifecycle/
  │  改代码、跑检查与测试、准备验收清单与发布产物
  ▼
Nimi 工具链与运行库
  ├── @nimiplatform/app-tools   脚手架、同步技能与工作流、静态检查、联调与打包
  ├── @nimiplatform/nimi-coding 由 App Tools 在 init/sync/check 内部调用的工程同步工具
  ├── @nimiplatform/app-shell   Nimi Center 壳层（登录态、连接状态、模型槽位、远程隧道）
  ├── @nimiplatform/sdk         29 项 AI 能力、存储、应用互调与伙伴协作的类型化客户端
  └── @nimiplatform/kit         可选 React 19 基础组件、Electron 宿主辅助与本机 OpenAI 桥接
```

### 三方职责边界

| 角色 | 负责的事情 | 不需要负责的事情 |
| --- | --- | --- |
| **你** | 产品目标、必须保留的体验、关键取舍拍板、实机体验验收、发布最终授权 | 死记清单 YAML 字段、AST 校验规则或 GitHub Actions 发布配置 |
| **你的 AI Coding Agent** | 阅读项目与开发技能、选择/调整载体与槽位、改代码、运行 `nimi-app check` 与测试、定位根因、准备发布清单 | 擅自删减产品功能、编造通过结果、未经你同意直接推送发布标签 |
| **Nimi 工具链** | 提供随版本发布的生命周期技能、确定性静态护栏（`nimi-app check`）、本地桌面/网页联调壳层、打包器与类型化接口 | 替你决定产品形态、领域数据模型或视觉交互 |

### 每个组件各自解决什么问题

- **你的 AI Coding Agent 与 `@nimiplatform/nimi-coding` 的区别**：这是**两件完全不同的事**。与你对话、帮你写代码的是你自己的 AI Coding Agent（Claude Code、Codex、Cursor、Antigravity 等）；而 `@nimiplatform/nimi-coding` 是 App Tools 在 `init`、`sync`、`check` 过程中内部调用的工程同步工具，用于维护仓库里的托管指南。**它不是 AI Coding Agent 的替代品**，应用开发者也无需手动学习或运行 `nimicoding`。
- **`AGENTS.md` 与 `.agents/skills/nimi-app-lifecycle/`**：包含 15 个文件的生命周期技能包（`SKILL.md` 加 14 份专项任务指南，覆盖只读评估、新建、适配、平台缺口排查、升级、同步上游、验收、安全声明、商店素材与发布）随 `@nimiplatform/app-tools` 一同发布。在初始化及同步（`init` / `sync`）时，App Tools 会维护项目内对应的技能副本与 `AGENTS.md` 托管段落，并在运行 `nimi-app check` 时发现受管指南的版本漂移。
- **`@nimiplatform/app-tools`（`nimi-app` CLI 与 Vite 插件）**：提供 `create`、`init`、`sync`、`check`、`dev`、`test`、`build`、`pack`。其中 `check` 会做清单结构、源码 AST 与依赖锁文件的确定性检查，把常见接入错误拦在启动之前。详见 [CLI 与 Vite 插件参考](/zh/reference/cli)。
- **`@nimiplatform/app-shell`（Nimi Center）**：在应用中挂载一次，即可提供账号登录、主电脑连接状态、按槽位选模型和远程隧道状态——应用无需再自己开发模型设置页或密钥保管逻辑。详见 [App Shell 与 Nimi Center](/zh/build/app-shell)。
- **`@nimiplatform/sdk`**：通过 `shell.scope.client` 提供 29 项多模态 AI 能力、异步长任务、私有存储、应用互调（`integration.provide` / `integration.consume`）、持续伙伴与 Realm 代理。现有 Vercel AI SDK 项目也可直接接入 [`@nimiplatform/sdk-adapter-vercel-ai`](/zh/sdk/adapters)。详见 [SDK 总览](/zh/sdk/)。
- **`@nimiplatform/kit` *（可选）***：你可以继续使用自己熟悉的前端框架（React、Vue、Svelte 或原生 TypeScript）。只有在需要现成的 React 19 基础组件、`native` Electron 宿主辅助工具，或需要为现有 Node/Python 后端提供本机 OpenAI 兼容环回桥接时，才需要引入 Kit。详见 [Kit UI](/zh/build/kit-ui)。

---

## 各阶段前置准备与“完成”标准 {#ownership}

你不需要在第一分钟就把所有工具全部装齐：

| 环境 / 前置条件 | 什么时候才需要 |
| --- | --- |
| **单纯只读可行性评估** | 无需预先安装任何 Nimi 工具链或 Nimi Home |
| **AI Coding Agent** | 开始评估或开发时 |
| **Node.js 与 pnpm** | 创建项目、安装依赖、执行工程检查命令之前（[版本要求](/zh/start/install)） |
| **Nimi Home**（Beta `0.3.0+`，开发者模式） | 本地运行应用、桌面/网页联调以及安装验收 `.nimiapp` 时 |
| **已准备好的模型**（本地 / 外部 / 云端） | 验证真实 AI 调用与输出质量时 |
| **GitHub Release 与 Registry 配置** | 进入公开交付与商店上架阶段时 |

有三件事始终由你掌控：

1. **`nimi-app check` 是静态护栏，不能替代真实使用验收。** 静态检查能捕获清单错误、导入违规和锁文件/指南漂移，但无法代替人去判断界面是否顺手、模型输出是否符合业务格式、取消和保存是否可靠。务必在真实运行环境中走完关键流程，并要求 AI 把未能实机验证的环节如实标明为 `NOT-VERIFIED`。
2. **遇到平台缺口时隔离推进，而不是卡死全局。** 如果某项特定能力遇到真正的 Nimi 平台缺口，先保留该项原有行为与最小复现证据，继续完成不依赖该缺口的其他适配工作，不静默降级或绕过平台边界。
3. **关键取舍与发布开关由你拍板。** 重大范围调整先确认再动手，推送发布标签或提交外部 Registry PR 前必须由你审阅并明确授权。

### 手工指南与 Agent 引导入口

- **AI Coding Agent 稳定引导入口**：[`/zh/agent`](/zh/agent) · [`/llms.txt`](/llms.txt)
- **手工快速上手**：[准备开发环境](/zh/start/install) · [收到第一条 AI 回复](/zh/start/create-an-app) · [接入已有项目](/zh/build/)
- **深入技术参考**：[SDK 总览](/zh/sdk/) · [App 清单（v2）](/zh/reference/manifest) · [AI 能力清单](/zh/reference/capabilities) · [发布总览](/zh/ship/)

## Source Basis

- [`app-tools/skills/nimi-app-lifecycle/SKILL.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/SKILL.md)
- [`app-tools/bin/nimi-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/bin/nimi-app.mjs)
- [`app-tools/lib/app-lifecycle-guidance.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-lifecycle-guidance.mjs)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)

<p align="center">
  <img src="assets/readme/nimi-logo.svg" alt="Nimi" width="76" />
</p>

<h1 align="center">Nimi</h1>
<p align="center"><strong>让 AI 真正属于你。</strong></p>
<p align="center"><a href="README.md">English</a> · 简体中文</p>

<p align="center">
  <a href="https://nimi.ai/zh/download/"><strong>下载</strong></a> ·
  <a href="https://nimi.ai/zh/apps/">应用目录</a> ·
  <a href="https://docs.nimi.ai/zh/start/develop-with-ai">用 AI 开发应用</a> ·
  <a href="https://docs.nimi.ai/zh/">文档</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a>
</p>

**Nimi 是由用户自主掌控的跨终端 AI 基座。** 今天，它从个人电脑出发，以开源、本地优先的个人 AI 系统和独立应用生态的形式交付。

你可以给笔记摘要换个模型，继续用熟悉的编辑器。也可以换个编辑器，继续使用已经准备好的模型。同样，你可以分别选择在哪里计算、和哪位伙伴工作，以及允许哪些应用互相调用哪些操作。

对软件作者来说，用户的个人电脑提供了共享的执行环境。你保留自己的代码仓库、界面、账号体系和业务数据。Nimi 负责模型准备、请求路由、凭据保管和权限检查。如何使用结果，仍由你的应用决定。

[Nimi 的哲学](PHILOSOPHY.zh-CN.md)解释背后的原则。[愿景](VISION.zh-CN.md)讨论更广泛的设备支持、未经相互适配的应用之间如何协作等长期目标。

## 安装公开测试版

[**Nimi 0.4.0 Beta**](https://github.com/nimiplatform/nimi/releases/tag/nimi%2Fv0.4.0) 包含桌面版 Home、Runtime 和必要的系统辅助程序。可以直接在 Home 和伙伴轻聊，也可以选择符合条件的聊天应用。独立应用需另行安装。

| [下载](https://nimi.ai/zh/download/) | 支持的系统 | 安装前须知 |
| --- | --- | --- |
| macOS `.pkg` | Apple 芯片，macOS 26 或 27（最低 `26.0`） | 已签名并通过公证 |
| Windows `.exe` | x64，系统版本 `10.0.19041` 或更高 | **此测试版未签名。** 请与发行页核对文件的 SHA-256，不一致时停止安装。 |

首次启动时，联网通过浏览器登录 Nimi 账号，选择本机数据目录。在「AI 能力」中准备本机模型，或连接外部执行器、云端服务商。回到 Home 试问一个简短的问题。只要本机登录身份和授权仍有效，离线时仍可使用已准备好的本机模型和部分本地数据。账号服务、从目录新装或更新应用需要联网。[安装指南](https://docs.nimi.ai/zh/guide/install) · [下载验证](SECURITY.md#signed-artifact-verification)

## Nimi 如何工作

<p align="center">
  <img src="assets/readme/readme-architecture-zh.svg" alt="桌面会话与获准的远程客户端连接主电脑 Runtime。Cognition 管理记忆，Realm 负责身份和主机绑定，与 AI 执行分离。" width="100%" />
</p>

| 组件 | 职责 |
| --- | --- |
| [桌面版 Home](apps/desktop/) | 安装后的产品入口。管理模型、应用、授权与伙伴，确认新增或变更的远程来源。 |
| [网页版 Home](https://nimi.ai/account) | 登录后的浏览器入口。办理账号事务、打开已发布的网页应用，执行受支持的主电脑远程管理操作。 |
| [Runtime](runtime/) | 运行在电脑上的 Go 服务。校验会话、保管凭据、执行请求，负责伙伴对话和活动的最终提交。 |
| [Cognition](nimi-cognition/) | 进程内独立运行的记忆引擎，按伙伴隔离长期记忆与知识。 |
| Realm | 仓外私有服务。负责账号、社交关系、共享世界和角色定义、主电脑绑定与连接信令。本机推理在电脑上执行。 |

桌面应用通过已验证的本机会话访问 Runtime。`managed-web` 应用运行在桌面沙箱内，`native` 应用自带宿主。托管在 `<slug>.nimi.xyz` 的网页应用拥有独立的来源和会话。部分应用允许访客体验，访客身份不授予个人 Runtime 的使用权。

[获准的网页和 Android 客户端](https://docs.nimi.ai/zh/ship/web-and-mobile)需要通过身份验证、获得授权，并直连账号绑定且在线的主电脑。直连失败时没有中继。多个客户端访问的是同一个 Runtime，多台 Runtime 之间不会自动同步。Android 支持情况取决于具体应用。

### 模型与算力

[能力目录](config/platform-canonical-capability-catalog.yaml)定义了 **29 项 AI 能力**，涵盖文本、文档、视觉、图像、视频、语音、音乐、实时交互和世界生成。契约定义操作，能否执行取决于模型、硬件和受支持的路径。

- **本机（Local）** 使用托管引擎和已校验的模型文件。本机请求失败时不会静默切换到云端。槽位可以通过 `local_only` 限定本机执行。
- **外部（External）** 将请求发往登记的执行器，例如 Ollama 或 ComfyUI。请确认服务运行在本机、局域网还是其他远程主机上。
- **云端（Cloud）** 将必要的上下文发给选定的服务商，可能产生费用。[服务商配置](config/runtime-provider-capabilities.yaml)包含 **49 种托管云服务配置**。Runtime 保管连接凭据，应用代码无需接触密钥。

<details>
<summary>查看能力标识、执行路径与集成方式</summary>

<img src="assets/readme/readme-capabilities-zh.svg" alt="按任务分组的能力标识，以及执行路径、消息通道和 MCP 工具" width="100%" />

[能力参考](https://docs.nimi.ai/zh/reference/capabilities) · [模型配置](https://docs.nimi.ai/zh/desktop/local-ai)

</details>

### 伙伴与跨应用协作

同一位伙伴（`LocalAgent`）可以在 Home 或获准的聊天应用中接续对话。启用自主生活后，Runtime 会在设定的范围和预算内推进模拟日常，无需安装 Utopia。向电脑上的应用委托工作时，需要确认接收方。更改选择只影响之后的任务。

应用也能直接互调，无需经过语言模型。提供方（`integration.provide`）运行在受保护的桌面会话中，按可信的 `consumerRef` 隔离数据。调用方（`integration.consume`）只能调用获准的操作。Runtime 还支持接入 [MCP 工具和消息通道](https://docs.nimi.ai/zh/runtime/integrations)。

<img src="assets/readme/readme-workflow-zh.svg" alt="应用直接互调的示例，以及确认后的任务如何交给电脑上的工作应用" width="100%" />

源码示例包括 [Readest 书库服务](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts)、对应的[网页客户端](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-integration.ts)和 [PDFMathTranslate 翻译服务](https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts)。

### 项目与发行状态

2026 年 12 月 23 日，[公开目录](https://nimi.ai/zh/apps/)收录 **51 款应用**，其中有 42 款开源适配和 9 款 Nimi 原生项目。49 款有桌面包，47 款有网页入口，二者有重叠。请在各应用页面核对当前系统、版本和权限要求。仅声明移动端载体不能证明已发布 Android 版本。

**关于开源适配。** 在生态建设早期，Nimi 主动承担初始接入和维护成本，让原项目团队可以先看到实际效果。由 Nimi 独立适配的版本并非原项目官方发行，也不代表原项目方背书。我们欢迎原项目方接续维护或自主发行，即使许可允许继续使用，也会尊重其撤下意愿。[开源适配原则](OPEN_SOURCE_ADAPTATIONS.zh-CN.md) · [联系生态团队](mailto:ecosystem@nimi.ai)

- **主仓源码**可从 [Home](apps/desktop/)、[Harness 的工具发现](apps/harness/src-electron/integration-tools.ts)和[会话服务](apps/harness/src-electron/session-provider.ts)读起。也可使用 [Lab](apps/lab/) 做本地开发验证。
- **目录中的实例**包括同时提供与调用集成操作的 [NoteGen](https://github.com/nimiplatform/note-gen)，以及面向音乐创作的 [Overtone](https://github.com/nimiplatform/nimiapp-overtone)。
- **已有独立发行包**的 [Harness](https://github.com/nimiplatform/nimiapp-harness/releases) 用于电脑工作委托，[Nimi 2D Studio](https://github.com/nimiplatform/nimi2d/releases) 用于角色创作。两者均未出现在上述目录快照中。使用前请核对发行包与新版 Home 的兼容性。
- **独立开发中**的项目包括聊天应用[织羽](https://github.com/nimiplatform/nimiapp-zhiyu)、桌面形象应用 [Nimi Avatar](https://github.com/nimiplatform/nimiapp-avatar) 和伙伴生活空间应用 [Utopia](https://github.com/nimiplatform/nimiapp-utopia)。

## 开发应用

把[官方 Agent 引导入口](https://docs.nimi.ai/zh/agent)交给 AI 编程助手，说明要评估、新建还是修改已有项目。[nimi-app-lifecycle 技能](app-tools/skills/nimi-app-lifecycle/SKILL.md)按任务提供操作指南。已初始化的应用优先遵循项目自己的指令、本地技能与已安装版本。

**新建项目。** 使用 Node.js `>=24.24.0 <25.0.0` 和 pnpm `10.34.9`。在本仓库之外的工作目录执行创建命令，检查文件清单后确认创建。

```sh
pnpm dlx --package=@nimiplatform/app-tools@latest nimi-app create \
  --dir my-editor-app --carrier managed-web --app-id com.example.editor \
  --version 0.1.0 --title "Example Editor" \
  --package-name example-editor --author "Your Team"
cd my-editor-app
pnpm install
pnpm run init
pnpm run sync
pnpm run check
```

登录桌面版 Home，启用开发者模式，然后在应用目录执行 `pnpm dev`。[创建应用](https://docs.nimi.ai/zh/start/create-an-app) · [Hello Nimi 笔记示例](examples/apps/hello-nimi-app/)

**已有项目。** 先做[只读评估](app-tools/skills/nimi-app-lifecycle/references/audit.md)。决定[接入](https://docs.nimi.ai/zh/build/)后，选择载体，在 v2 版 `nimi.app.yaml` 中声明权限与能力槽位。准备好 `NIMI_APP.md`、开发和构建脚本。安装 App Tools 后，用 `pnpm exec nimi-app init --adopt --dry-run` 预览初始化改动。自动化脚本可加 `--json`。核对后在项目内安装匹配的 `@nimiplatform/nimi-coding`，再[应用改动](app-tools/skills/nimi-app-lifecycle/references/adapt.md)。

[Hello Nimi 笔记的清单](examples/apps/hello-nimi-app/nimi.app.yaml)为 `main` 槽位声明了 `text.generate`。[流式调用实现](examples/apps/hello-nimi-app/src/notes-store.ts)把 App Shell 已连接的客户端（`scope.client`）传给 SDK，等待确认完成的结果。下面的函数来自 `@nimiplatform/sdk/ai`。

```ts
const model = createNimiLocalAppTextModel(client.ai, { slotId: 'main' });
```

| 任务 | 入口 |
| --- | --- |
| 接入应用、选择模型 | [App Shell](packages/app-shell/README.md) · [Kit 界面和 Electron 桥接](kit/README.md) · [自托管网页示例](examples/remote-runtime-web/) |
| 调用 AI 或与伙伴协作 | [TypeScript SDK](sdks/typescript/README.md) · [SDK 示例](examples/sdk/) · [Vercel AI SDK 适配器](examples/sdk/04-vercel-ai-sdk.ts) · [伙伴与记忆](https://docs.nimi.ai/zh/runtime/agents-and-memory) |
| 测试、打包和发布 | [App Tools](app-tools/README.md) · [发布指南](https://docs.nimi.ai/zh/ship/) · [应用注册表](https://github.com/nimiplatform/nimi-app-registry) |

桌面 `.nimiapp` 包、托管网页包和商店展示素材各自独立发布。进入公开目录需要提供公开的 GitHub 仓库、匹配的开源许可和不可变 GitHub Release，提交注册表审核。通过审核后仍需单独验证实际安装。

## 参与主仓贡献

先阅读[本地开发](LOCAL_DEVELOPMENT.md)、[贡献指南](CONTRIBUTING.md)和[测试指南](TESTING.md)。贡献者可使用 [Nimi Coding](https://docs.nimi.ai/zh/nimicoding/) 查询[产品权威规范](.nimi/spec/)。传输契约见[协议目录](proto/)，整体设计见[架构说明](https://docs.nimi.ai/zh/platform/)。

本仓维护[账号与门户集成](apps/web/)、[安装网关](apps/install-gateway/)和[托管网页交付](apps/hosted-web/)。公共网站与 Docs 的创作工程位于 `nimi-creative`。详见[工程事实交接](scripts/release/handoff/REFRESH.md)与[发行流程](RELEASE.md)。

由 **Nimi Network Limited** 维护 · [组件许可](LICENSE) · [治理](GOVERNANCE.md) · [安全](SECURITY.md) · [更新日志](CHANGELOG.md) · [nimi.ai](https://nimi.ai/)

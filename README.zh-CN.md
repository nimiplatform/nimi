<p align="center">
  <img src="docs/assets/nimi-logo.svg" alt="Nimi" width="76" />
</p>

<h1 align="center">Nimi</h1>
<p align="center"><strong>让 AI 真正属于你。</strong></p>
<p align="center"><a href="README.md">English</a> · 简体中文</p>

<p align="center">
  <a href="https://nimi.ai/download"><strong>下载 Beta (v0.3.0)</strong></a> ·
  <a href="https://docs.nimi.ai/zh/start/create-an-app">创建应用</a> ·
  <a href="docs/zh/build/index.md">接入已有项目</a> ·
  <a href="https://docs.nimi.ai/zh/">文档</a> ·
  <a href="https://nimi.ai/apps">应用目录</a> ·
  <a href="docs/zh/philosophy.md">Nimi 的哲学</a> ·
  <a href="VISION.zh-CN.md">愿景</a> ·
  <a href="https://discord.gg/BQwHJvPn">Discord</a>
</p>

---

**Nimi 是由用户自主掌控的跨终端 AI 底座——现阶段从你的个人电脑出发，以开源、本地优先的个人 AI 系统与开放应用生态形态交付。**

在 Nimi 中，**模型、算力位置、持续演进的个人 AI 伙伴，以及各类专业软件可以各自独立选择、配置与演进**。

用户可以在多款应用中复用自己准备好的 AI 能力，与同一位拥有独立长期记忆的伙伴持续协作，并自主决定哪些应用可以在什么范围内彼此调用。

开发者可以保留自己的代码仓库、技术栈、界面与业务数据，通过统一运行环境获得多模态算力路由、凭据隔离托管、开放集成与跨端访问能力，也可以将自己擅长的专业操作开放给其他应用。

| 维度 | 当前工程覆盖 |
| --- | --- |
| **多模态 AI** | 29 项统一规范能力，覆盖文本、图像、文档、视觉、视频、语音、音乐与实时交互 |
| **执行路径** | 本机托管引擎（Local）、外部执行器（External）与内置 49 种云端服务配置（Cloud）自由路由 |
| **开放集成** | 集成外部工具与消息生态（如 MCP、微信、QQ 机器人、Telegram、飞书、OneBot 等）及生态内应用互调 |
| **生态实践** | 55 款核心与开源适配应用（含 15 款声明双向提供与消费能力的跨应用协作实践） |

> 想了解背后的核心原则与长期构想？请阅读 [Nimi 的哲学](docs/zh/philosophy.md) 与 [Nimi 的愿景](VISION.zh-CN.md)。

---

## 采用 Nimi 意味着什么

将一个真实产品接入 Nimi，核心是把模型运维、密钥安全、多模态执行、权限治理与跨端传输交给公共底座，让你专注做好软件本身的专业体验。

| 维度 | 具体边界 |
| --- | --- |
| **Nimi 替你承担** | 29 项多模态 AI 路由与本地/外部/云端切换；模型下载、文件哈希校验、推理引擎托管与硬件加速环境检查；服务商 API Key 与外部消息/MCP 凭据保管及按操作授权；伙伴独立长期记忆；桌面 `.nimiapp`、Hosted Web 与点对点跨端直连传输。 |
| **你的项目保留** | 独立 Git 仓库、原有 UI 框架与交互设计、自有领域数据模型与私有存储、已有业务账号体系（自托管 Web 同样适用）。 |
| **需要接受的边界** | 用户需安装并登录 Nimi Home；主电脑需在线执行本机能力或接受远程直连；作为能力提供方（`integration.provide`）需运行在主电脑受保护的桌面宿主会话上，并按 Runtime 传入的可信 `consumerRef` 隔离调用方数据；通过公开目录分发的原生与第三方适配应用须开源。 |

---

## 29 项统一多模态 AI 能力与开放连接网关

Nimi Runtime 并不是单一的 LLM 对话代理，而是面向个人电脑与开放应用生态构建的**全模态本地优先执行底座**，同时提供统一的外部集成与消息授权网关：

<p align="center">
  <img src="docs/assets/readme-capabilities-zh.svg" alt="Nimi 29 项统一多模态 AI 能力、三路算力与开放集成网关全景图" width="100%" />
</p>

- **29 项统一多模态能力，零模型硬编码**：覆盖多模态理解与结构化 JSON/工具调用、4× 图像与视频超清、实时换脸、本地 OCR 与版面解析、音色克隆、人声伴奏分离、歌声转换、音乐生成、音频自动扒谱（MIDI）及低延迟双工实时语音（完整清单见 [能力目录](config/platform-canonical-capability-catalog.yaml)）。应用只声明能力槽位，实际模型由用户在 Home 中统一配置与切换。
- **本机、外部、云端三路自由路由**：
  - **Local（本机托管）**：Runtime 托管本地推理引擎，检查 Metal / CUDA / Vulkan 硬件加速并校验权重哈希；**本地请求失败绝不会静默降级到云端**，并支持通过 `local_only` 严格锁定本机执行。
  - **External（外部执行器）**：登记用户自选的 **Ollama**、**ComfyUI** 等外部推理服务（可在本机、局域网或远程部署），应用不硬编码本机端口。
  - **Cloud（云端服务）**：内置 **49 种云端服务配置**（覆盖 OpenAI、Anthropic、Gemini、DeepSeek、Kimi、GLM、DashScope、Volcengine、ElevenLabs、Fish Audio、Flux、Runway、Kling、Luma、OpenRouter 等）及自定义 OpenAI 兼容端点与 OAuth 连接器；凭据保存在系统受保护存储中，**永不进入应用代码**。
- **开放的应用与服务集成**：Nimi 将独立应用提供的专业操作、外部 **MCP 工具与知识服务**，以及 **微信、QQ 机器人、Telegram、飞书、OneBot v11** 等消息服务接入统一的能力发现与授权体系。应用既可以调用其他参与者提供的能力，也可以开放自己的专业操作；用户按具体操作分别授权，连接凭据由 Runtime 统一保管，随时可单独收回。

---

## 跨应用互调、持续伙伴与多应用协作

接入 Nimi 的软件既保持独立可用，也能在用户授权下直接协作或由智能主体串联起来：

<p align="center">
  <img src="docs/assets/readme-workflow-zh.svg" alt="Nimi 生态应用确定性互调与多应用协作工作流示意图" width="100%" />
</p>

- **不经 AI 即可确定性互调**：同一个应用可以同时提供能力（`integration.provide`）与消费能力（`integration.consume`），无需经过模型即可执行稳定、可验证的跨应用操作——例如 [**Readest**](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-provider.ts) 桌面端开放本机书库供[授权网页端](https://github.com/nimiplatform/readest/blob/nimi/apps/readest-app/src/services/nimi/library-integration.ts)直连读取，[**PDFMathTranslate**](https://github.com/nimiplatform/PDFMathTranslate/blob/nimi/src-electron/document-provider.ts) 向其他授权应用开放论文双语翻译，[**Nimi Harness**](apps/harness/src-electron/integration-tools.ts) 既发现并调用授权工具，也[向授权客户端开放任务会话与进度](apps/harness/src-electron/session-provider.ts)。
- **持续伙伴与独立长期记忆**：本机伙伴由 Runtime 驱动，长期记忆由独立的 **Cognition** 引擎按伙伴严格隔离保存。在 **Nimi Home**、**织羽**（对话）与桌面具身浮窗 **Avatar** 之间，伙伴身份与对话连续衔接；织羽可在用户确认简报后将任务交接给工作台，普通业务应用不会因此获得读取私密聊天记录的权限。
- **推进中的多应用串联工作流**：围绕数字伙伴形象演进——在 **Nimi Harness** 发起任务 → 调用 **Persona Studio** 创作并更新角色设定与参考形象 → 调用 **Live2D Studio** 生成可动模型（人可随时直接打开同一工程微调细节）→ 最终呈现在桌面 **Avatar** 中。每一环都是可独立使用的开源应用，共享同一套底座能力。

---

## 系统架构、执行路径与数据边界

Nimi 将本机执行、长期记忆、外部执行器、可选云端服务与生态身份清晰拆分——**用户自主决定计算发生在哪条路径，本地推理提示词绝不发往 Realm**：

<p align="center">
  <img src="docs/assets/readme-architecture-zh.svg" alt="Nimi 系统架构、执行路径（Local、External、Cloud）与 Realm 数据边界示意图" width="100%" />
</p>

| 组件 | 核心职责 |
| --- | --- |
| **Nimi Home** | 面向用户的控制台与入口：桌面端负责本地模型、引擎、通道授权与应用管理，网页端（[nimi.ai/account](https://nimi.ai/account)）负责账号与受支持电脑连接管理。 |
| **Runtime**（[`runtime/`](runtime/)） | 运行在你主电脑上的开源 Go 守护进程，负责 29 项 AI 路由、权限准入、凭据保管、应用互调、对话提交与私有存储。 |
| **Cognition**（[`nimi-cognition/`](nimi-cognition/)） | 进程内独立的开源长期记忆引擎，按伙伴严格隔离记忆与来源材料，不自动上传云端。 |
| **Realm**（仓外私有服务） | 承担账号身份、主电脑绑定、点对点直连信令、人类好友社交（与本机 AI 对话彻底隔离）及共享世界/角色元数据；应用经 Runtime 代理访问，不持有原始令牌。 |

桌面端同时支持沙箱托管网页应用（`managed-web`）与原生桌面应用（`native`）。主电脑在线且网络允许时，已授权的托管网页应用（`https://<slug>.nimi.xyz`）、自托管网站与 Android 客户端**点对点直连你的主电脑，不经云端中继**。

---

## 开发工具链与接入路径

- **[`@nimiplatform/app-tools`](app-tools/README.md)**：CLI、清单校验、本地联调与桌面 `.nimiapp` / Hosted Web / Storefront 打包工具。
- **[`@nimiplatform/app-shell`](packages/app-shell/README.md)**：内置 Nimi Center，接入登录态、主电脑连接状态与按槽位模型选择。
- **[`@nimiplatform/sdk`](sdks/typescript/README.md)**：类型化客户端（多模态 AI、应用互调、Agent/记忆、Realm 代理与 [Vercel AI SDK 适配器](examples/sdk/04-vercel-ai-sdk.ts)）。
- **[`@nimiplatform/kit`](kit/README.md)**：可选的共享 React 19 UI 原语与原生桌面桥接组件。

应用只需在 `nimi.app.yaml` 中声明能力槽位（例如文本生成槽位 `main`），通过已连接的 App Shell 获取 `scope`，调用侧代码不写入具体模型地址或服务商密钥：

```ts
// 应用按槽位调用能力；具体模型、算力位置与凭据由用户在 Nimi Home 统一管理
const model = createNimiLocalAppTextModel(scope.client.ai, { slotId: 'main' });
const { text } = await model.generateText({
  messages: [{ role: 'user', content: [textPart(`请总结以下内容：\n${note}`)] }],
  signal: scope.signal,
});
```

将一个已有项目完整接入 Nimi 涉及清单规划、载体选择与权限配置，请按目标进入对应完整指南：

| 你的目标 | 推荐入口 |
| --- | --- |
| **用 AI Coding Agent 新建、评估或适配应用** | [用 AI 开发或适配 Nimi 应用](https://docs.nimi.ai/zh/start/develop-with-ai) · [AI Agent 引导入口](https://docs.nimi.ai/zh/agent) |
| **从零创建第一个 Nimi 应用** | [准备环境](https://docs.nimi.ai/zh/start/install) → [创建应用并跑通回复](https://docs.nimi.ai/zh/start/create-an-app) · [Hello Nimi Notes 示例](examples/apps/hello-nimi-app/) |
| **将已有开源 / Web / Electron 仓库接入 Nimi** | [已有项目系统性接入指南](docs/zh/build/index.md) · [保留自有账号的自托管网站示例](examples/remote-runtime-web/) |
| **调用多模态 AI 或复用 Vercel AI SDK** | [SDK 示例集](examples/sdk/) · [选择本地、外部或云端模型](https://docs.nimi.ai/zh/desktop/local-ai) |
| **让应用互相调用、接入 MCP 或消息通道** | [应用互联、MCP 与消息通道指南](https://docs.nimi.ai/zh/runtime/integrations) |
| **集成持续伙伴、长期记忆与工作台协作** | [跨应用伙伴协作](docs/zh/platform/agents.md) · [Agent 与记忆接口](docs/zh/runtime/agents-and-memory.md) |
| **打包多端资产并发布到应用目录** | [打包与发布指南](docs/zh/ship/index.md) · [Nimi App Registry](https://github.com/nimiplatform/nimi-app-registry) |

---

## 安装体验与环境要求

- **安装 Nimi Home**：公开 Beta 已发布至 **[`v0.3.0`](https://github.com/nimiplatform/nimi/releases)**（前往 [nimi.ai/download](https://nimi.ai/download) 下载），内置 **Nimi Home**、**Runtime**、**织羽** 与 **Avatar**，支持 Apple Silicon Mac（macOS `26.0+`）与 Windows x64（`10.0.19041+`）。该版本已直接满足 v2 桌面应用本地调试要求（`Home 0.3.0-rc.1+`），无需另行从源码编译桌面端。
- **首次运行前提**：在浏览器登录 Nimi 账号后，在 Home 的 **AI 能力** 中准备本地模型、登记外部执行器或添加云端连接器。选用云端服务商时仅发送该次请求所需上下文，可能产生服务商费用。
- **参与本仓源码开发**：需要 Node.js `>=24.24.0 <25.0.0` 与 pnpm `10.34.9`，详见 [LOCAL_DEVELOPMENT.md](LOCAL_DEVELOPMENT.md)。

---

## 仓库结构、开源边界与治理

| 路径 | 职责 |
| --- | --- |
| [`runtime/`](runtime/) | 本地优先的 Go 守护进程、gRPC 服务、29 项 AI 路由、连接器与开放集成网关 |
| [`nimi-cognition/`](nimi-cognition/) | 进程内独立的伙伴长期记忆与认知引擎 |
| [`sdks/`](sdks/) | 主力 [TypeScript SDK](sdks/typescript/README.md)（`@nimiplatform/sdk`）、Vercel AI SDK 适配器与代码生成器 |
| [`packages/`](packages/) | [`@nimiplatform/app-shell`](packages/app-shell/README.md)（Nimi Center 与模型控制）及共享包 |
| [`kit/`](kit/) | 共享 React 19 UI 原语、功能模块与 Electron 原生桥接（`@nimiplatform/kit`） |
| [`app-tools/`](app-tools/) | CLI、Vite 插件、打包与发布工具链（`@nimiplatform/app-tools`） |
| [`apps/`](apps/) | 第一方应用（Home `desktop`、`zhiyu`、`avatar`、`harness`、`utopia`、`lab`、`web` 等） |
| [`examples/`](examples/) | 可运行的 v2 应用模板、SDK 示例与自托管网页/移动端参考实现 |
| [`proto/`](proto/) · [`.nimi/spec/`](.nimi/spec/) | 传输协议契约（`proto/runtime/v1`）与规范权威定义根目录 |
| [`docs/`](docs/) | [docs.nimi.ai](https://docs.nimi.ai/zh/) 文档源码，含 [Nimi 的哲学](docs/zh/philosophy.md) |

- **开源许可与私有服务边界**：本仓库中的核心基座、SDK、Kit、App Tools 与第一方应用采用 Apache-2.0、MIT 或 CC-BY-4.0 开源（完整组件映射见 [LICENSE](LICENSE)）。通过公开目录分发的原生与第三方适配应用均坚持开源透明（见 [Nimi 的哲学 · 原则 P4](docs/zh/philosophy.md)）；外部闭源软件与商业服务可通过明确的执行器与集成边界接入。承担账号、人类社交与共享世界元数据的 **Realm** 服务端为独立私有组件，位于公开仓库之外。
- **社区与治理**：[系统架构](docs/zh/platform/index.md) · [从源码运行](LOCAL_DEVELOPMENT.md) · [贡献指南](CONTRIBUTING.md) · [测试指南](TESTING.md) · [安全报告](SECURITY.md) · [更新日志](CHANGELOG.md) · [项目治理](GOVERNANCE.md) · [发布流程](RELEASE.md) · [Discord](https://discord.gg/BQwHJvPn)

---

## 生态应用清单（55 款核心与开源适配应用）

目前 Nimi 生态已覆盖 **6 款主仓核心应用**、**9 款 Nimi 原生生态应用** 与 **40 款开源第三方适配应用**（共 **55 款**），横跨音视频与角色创作、伙伴对话、知识研究、编程工作台、设计图表与效率生活，其中 **15 款应用已在清单中声明双向提供与消费能力**。浏览与安装请前往 **[nimi.ai/apps](https://nimi.ai/apps)**，所有应用均可直接查阅源码作为接入参考：

| 领域 | 数量 | 应用（点击直达源码仓库） |
| --- | ---: | --- |
| **主仓核心应用** | 6 | [Nimi Home](apps/desktop/) · [织羽 Zhiyu](apps/zhiyu/) · [Avatar](apps/avatar/) · [Nimi Harness](apps/harness/) · [Utopia](apps/utopia/) · [Nimi Lab](apps/lab/) |
| **Nimi 原生生态应用** | 9 | [Persona Studio](https://github.com/nimiplatform/nimiapp-realm-persona-studio) · [World Studio](https://github.com/nimiplatform/nimiapp-realm-world-studio) · [Overtone](https://github.com/nimiplatform/nimiapp-overtone) · [Storybook](https://github.com/nimiplatform/nimiapp-storybook) · [奇物局](https://github.com/nimiplatform/nimiapp-odd-bureau) · [Inscape](https://github.com/nimiplatform/nimiapp-inscape) · [ParentOS](https://github.com/nimiplatform/nimiapp-parentos) · [PolyAgent](https://github.com/nimiplatform/nimiapp-polyagent) · [时镜](https://github.com/nimiplatform/nimiapp-shijing) |
| **视频、音频与角色创作** | 8 | [OpenCut](https://github.com/nimiplatform/OpenCut) · [OpenMontage](https://github.com/nimiplatform/OpenMontage) · [MoneyPrinterTurbo](https://github.com/nimiplatform/MoneyPrinterTurbo) · [VideoLingo](https://github.com/nimiplatform/VideoLingo) · [Toonflow](https://github.com/nimiplatform/Toonflow-app) · [VoiceStudio](https://github.com/nimiplatform/VoiceStudio) · [语核酱 Live2D Studio](https://github.com/nimiplatform/langcore-live2d-studio) · [Pose & Character Atlas](https://github.com/nimiplatform/ai-pose-gallery-zh) |
| **角色陪伴与对话客户端** | 5 | [airi](https://github.com/nimiplatform/airi) · [SillyTavern](https://github.com/nimiplatform/SillyTavern) · [Chatbox](https://github.com/nimiplatform/chatbox) · [NextChat](https://github.com/nimiplatform/NextChat) · [Prompt Optimizer](https://github.com/nimiplatform/prompt-optimizer) |
| **知识库、研究与阅读翻译** | 10 | [Readest](https://github.com/nimiplatform/readest) · [PDFMathTranslate](https://github.com/nimiplatform/PDFMathTranslate) · [Open Notebook](https://github.com/nimiplatform/open-notebook) · [DeepTutor](https://github.com/nimiplatform/DeepTutor) · [Vane](https://github.com/nimiplatform/Vane) · [WeKnora](https://github.com/nimiplatform/WeKnora) · [AnythingLLM](https://github.com/nimiplatform/anything-llm) · [NoteGen](https://github.com/nimiplatform/note-gen) · [Paperless-AI](https://github.com/nimiplatform/paperless-ai) · [Everyone Can Use English](https://github.com/nimiplatform/everyone-can-use-english) |
| **编程、工作台与智能体** | 6 | [DeepSeek Harness](https://github.com/nimiplatform/deepseek-harness) · [DeerFlow](https://github.com/nimiplatform/deer-flow) · [Dyad](https://github.com/nimiplatform/dyad) · [bolt.diy](https://github.com/nimiplatform/bolt.diy) · [Jev Search](https://github.com/nimiplatform/jev-search) · [Jev Ultrafast](https://github.com/nimiplatform/jev-ultrafast) |
| **设计、图表与演示** | 5 | [Open Design](https://github.com/nimiplatform/open-design) · [Open Pencil](https://github.com/nimiplatform/open-pencil) · [Next AI Draw.io](https://github.com/nimiplatform/next-ai-draw-io) · [Presenton](https://github.com/nimiplatform/presenton) · [Screenshot-to-Code](https://github.com/nimiplatform/screenshot-to-code) |
| **数据、会议、简历与生活** | 6 | [Data Formulator](https://github.com/nimiplatform/data-formulator) · [Meetily](https://github.com/nimiplatform/meetily) · [OpenWhispr](https://github.com/nimiplatform/openwhispr) · [Reactive Resume](https://github.com/nimiplatform/reactive-resume) · [Resume Matcher](https://github.com/nimiplatform/Resume-Matcher) · [Mealie](https://github.com/nimiplatform/mealie) |

<details>
<summary><strong>展开查看全部 55 款应用逐项说明与集成角色索引</strong></summary>

#### 主仓核心应用（6）
| 应用 | 集成/角色 | 简介 |
| --- | --- | --- |
| [Nimi Home](apps/desktop/) | 宿主入口 | 桌面主控台：29 项 AI 能力配置、模型库、推理引擎、连接授权与应用入口 |
| [织羽（Zhiyu）](apps/zhiyu/) | 伙伴对话 | 内置个人 AI 伙伴对话与确认简报任务交接应用 |
| [Avatar](apps/avatar/) | 桌面具身 | 内置桌面具身角色浮窗，延续同一位伙伴的身份、状态与对话 |
| [Nimi Harness](apps/harness/) | 双向互调 · 工作台 | 独立工作台与跨应用工具编排应用，消费外部工具并开放受保护任务会话 |
| [Utopia](apps/utopia/) | 自主栖息地 | 智能体自主栖息地体验 |
| [Nimi Lab](apps/lab/) | 能力调试 | 多模态 AI 能力交互调试与验证工作台 |

#### Nimi 原生生态应用（9）
| 应用 | 集成/角色 | 简介 |
| --- | --- | --- |
| [Persona Studio](https://github.com/nimiplatform/nimiapp-realm-persona-studio) | Realm 数据 · AI | 创建与管理 Realm Persona 角色设定、资料与创作草稿 |
| [World Studio](https://github.com/nimiplatform/nimiapp-realm-world-studio) | Realm 数据 · AI | 与 AI 共创 Realm 世界观设定、角色构想并发布整理世界 |
| [Overtone](https://github.com/nimiplatform/nimiapp-overtone) | 多模态 AI | 本地优先 AI 音乐工坊：词曲编排、乐谱编辑、分轨、扒谱与参考录音换声 |
| [Storybook](https://github.com/nimiplatform/nimiapp-storybook) | 多模态 AI | 角色与选择共同推进的互动故事阅读与创作 |
| [奇物局（Odd Bureau）](https://github.com/nimiplatform/nimiapp-odd-bureau) | 多模态 AI | 把照片里的物件变为有性格的角色，调查奇物谜案并编排音乐机关戏剧 |
| [Inscape](https://github.com/nimiplatform/nimiapp-inscape) | AI 能力 | 本地优先的性格探索与日常反思空间 |
| [ParentOS](https://github.com/nimiplatform/nimiapp-parentos) | AI 能力 | 本地优先的儿童成长记录、家庭档案与阶段提醒 |
| [PolyAgent](https://github.com/nimiplatform/nimiapp-polyagent) | 消费集成 · 伙伴 | 让 Agent 在约束策略下监控预测市场并管理订单与持仓 |
| [时镜（Shijing）](https://github.com/nimiplatform/nimiapp-shijing) | AI 能力 | 结合确定性历法排盘的个人节律观察与复盘应用 |

#### 开源第三方适配应用（40）
| 应用 | 领域 | 集成/角色 | 简介 |
| --- | --- | --- | --- |
| [OpenCut](https://github.com/nimiplatform/OpenCut) | 视频与音频 | 多模态 AI | 开源多轨音视频剪辑与语音转字幕工具 |
| [OpenMontage](https://github.com/nimiplatform/OpenMontage) | 视频与音频 | 多模态 AI | Agent 驱动的旁白、字幕与本地渲染视频制作系统 |
| [MoneyPrinterTurbo](https://github.com/nimiplatform/MoneyPrinterTurbo) | 视频与音频 | 提供能力 | 主题/脚本驱动的自动配音、字幕与 1080p 短视频生成 |
| [VideoLingo](https://github.com/nimiplatform/VideoLingo) | 视频与音频 | 多模态 AI | 语音转写、双语字幕对齐、人声分离配音与视频本土化 |
| [Toonflow](https://github.com/nimiplatform/Toonflow-app) | 视频与音频 | 多模态 AI | 短剧与漫剧剧本、分镜画布、角色资产与动画短片制作 |
| [VoiceStudio](https://github.com/nimiplatform/VoiceStudio) | 视频与音频 | 多模态 AI | 本地音色克隆、语音合成、有声书制作与视频配音 |
| [语核酱 Live2D Studio](https://github.com/nimiplatform/langcore-live2d-studio) | 视频与音频 | 多模态 AI | WebGL2 Live2D 角色动画、本地面捕与对话式角色创作 |
| [Pose & Character Atlas](https://github.com/nimiplatform/ai-pose-gallery-zh) | 视频与音频 | 双向互调 | 本机姿势、穿搭与人像组合参考及角色生成，支持跨端连接同一工作区 |
| [airi](https://github.com/nimiplatform/airi) | 陪伴与对话 | 伙伴协作 | 动画角色语音陪伴与持续对话体验 |
| [SillyTavern](https://github.com/nimiplatform/SillyTavern) | 陪伴与对话 | 多模态 AI | 角色扮演、世界书、工具与多模态交互高级前端 |
| [Chatbox](https://github.com/nimiplatform/chatbox) | 陪伴与对话 | 多模态 AI | AI 对话、文档检索与生图全能客户端 |
| [NextChat](https://github.com/nimiplatform/NextChat) | 陪伴与对话 | 双向互调 | 轻量多面具 AI 对话与生图客户端 |
| [Prompt Optimizer](https://github.com/nimiplatform/prompt-optimizer) | 陪伴与对话 | 多模态 AI | 提示词编写、对比优化与多模态测试工具 |
| [Readest](https://github.com/nimiplatform/readest) | 知识与阅读 | 双向互调 | 电子书阅读与批注，支持主电脑桌面端开放书库供授权网页端直读 |
| [PDFMathTranslate](https://github.com/nimiplatform/PDFMathTranslate) | 知识与阅读 | 双向互调 | 保留公式与插图的学术论文双语 PDF 翻译，支持跨应用能力调用 |
| [Open Notebook](https://github.com/nimiplatform/open-notebook) | 知识与阅读 | 多模态 AI | 隐私优先的研究工作区，支持带引用问答与多角色播客生成 |
| [DeepTutor](https://github.com/nimiplatform/DeepTutor) | 知识与阅读 | 多模态 AI | 本地优先的文档学习、解题、结构化笔记与学习规划工作区 |
| [Vane](https://github.com/nimiplatform/Vane) | 知识与阅读 | 双向互调 | 带可点击来源引用的 AI 联网与本地文档检索引擎 |
| [WeKnora](https://github.com/nimiplatform/WeKnora) | 知识与阅读 | 多模态 AI | 文档知识库检索、引用溯源与 Wiki 维护平台 |
| [AnythingLLM](https://github.com/nimiplatform/anything-llm) | 知识与阅读 | 多模态 AI | 工作区文档整理与带来源引用的知识问答 |
| [NoteGen](https://github.com/nimiplatform/note-gen) | 知识与阅读 | 双向互调 | 本地优先的灵感捕捉、Markdown 笔记与个人知识库检索 |
| [Paperless-AI](https://github.com/nimiplatform/paperless-ai) | 知识与阅读 | 双向互调 | 内置归档或 Paperless-ngx 文档自动标注与引用问答 |
| [Everyone Can Use English](https://github.com/nimiplatform/everyone-can-use-english) | 知识与阅读 | 双向互调 | 基于自有音视频与阅读材料的逐句英语精听、跟读与词汇练习 |
| [DeepSeek Harness](https://github.com/nimiplatform/deepseek-harness) | 编程与智能体 | 消费集成 | 本地编程与文件协作 Agent 工作台，配套远程 Web 伴侣端 |
| [DeerFlow](https://github.com/nimiplatform/deer-flow) | 编程与智能体 | 双向互调 | 深度研究、文档处理与长程任务工作区 |
| [Dyad](https://github.com/nimiplatform/dyad) | 编程与智能体 | 消费集成 | 本地 Git 工作区 AI 应用构建、预览与迭代工具 |
| [bolt.diy](https://github.com/nimiplatform/bolt.diy) | 编程与智能体 | 多模态 AI | 对话驱动的全栈 Web 应用生成、编辑与预览工作台 |
| [Jev Search](https://github.com/nimiplatform/jev-search) | 编程与智能体 | 双向互调 | 基于 `text.decide` 的自然语言检索源选择与多源链接排序 |
| [Jev Ultrafast](https://github.com/nimiplatform/jev-ultrafast) | 编程与智能体 | 双向互调 | 基于 `text.decide` 与 `text.generate` 驱动本地 Chrome 的单目标浏览器 Agent |
| [Open Design](https://github.com/nimiplatform/open-design) | 设计与演示 | 多模态 AI | 交互原型、演示文稿与多媒体协作设计工作台 |
| [Open Pencil](https://github.com/nimiplatform/open-pencil) | 设计与演示 | 双向互调 | AI 原生图层、组件与矢量设计编辑器，支持导出素材或代码 |
| [Next AI Draw.io](https://github.com/nimiplatform/next-ai-draw-io) | 设计与演示 | 多模态 AI | 用自然语言、图片与文档创建和编辑 draw.io 架构流程图 |
| [Presenton](https://github.com/nimiplatform/presenton) | 设计与演示 | 多模态 AI | AI 演示文稿生成、编辑与导出工具 |
| [Screenshot-to-Code](https://github.com/nimiplatform/screenshot-to-code) | 设计与演示 | 多模态 AI | 截图与录屏一键转可编辑前端代码，支持多版本对比微调 |
| [Data Formulator](https://github.com/nimiplatform/data-formulator) | 数据与效率 | 多模态 AI | 表格探索、分支分析、可视化对比与报告导出 |
| [Meetily](https://github.com/nimiplatform/meetily) | 数据与效率 | 多模态 AI | 隐私优先的会议录音、转写与决策纪要整理 |
| [OpenWhispr](https://github.com/nimiplatform/openwhispr) | 数据与效率 | 多模态 AI | 桌面语音听写、多人会议纪要、音频转写与基于笔记的对话 |
| [Reactive Resume](https://github.com/nimiplatform/reactive-resume) | 数据与效率 | 双向互调 | 隐私优先的简历制作、求职信定制与面试准备 |
| [Resume Matcher](https://github.com/nimiplatform/Resume-Matcher) | 数据与效率 | 多模态 AI | 对照岗位 JD 优化简历、审阅修改并导出 PDF |
| [Mealie](https://github.com/nimiplatform/mealie) | 数据与效率 | 双向互调 | 自托管家庭菜谱、膳食计划与采购清单管理 |

</details>

### 基于 Nimi 构建并发布你的应用

不必再为每款 AI 应用重复搭建模型设置、API Key 管理、本地推理引擎、消息通道授权或桌面/网页双端分发。把项目留在自己的 GitHub 仓库里，专注做好垂直场景，把底层 AI 能力与跨应用协作交给 Nimi：

1. **新建或适配**：从零创建请从 [创建第一个应用](https://docs.nimi.ai/zh/start/create-an-app) 起步；已有 Web / Electron 开源项目请按 [已有项目接入指南](docs/zh/build/index.md) 完成清单与能力槽位接入。
2. **组合多模态与跨应用能力**：直接消费 29 项多模态 AI 能力与开放连接通道，或将你的专业操作通过 [`integration.provide`](https://docs.nimi.ai/zh/runtime/integrations) 开放给生态中的其他应用与伙伴。
3. **统一工具链，多端交付**：使用 [`@nimiplatform/app-tools`](app-tools/README.md) 分别构建桌面 `.nimiapp`、托管网页版与商店资产，通过不可变 GitHub Releases 提交至 [**Nimi App Registry**](https://github.com/nimiplatform/nimi-app-registry)；审核通过后即可在 Nimi 应用目录与 `https://<slug>.nimi.xyz` 面向用户发布。

---

由 **Nimi Network Limited** 维护 · [nimi.ai](https://nimi.ai)

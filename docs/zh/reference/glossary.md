<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","definition.nimi.platform.product-lifecycle.home-surface"],"sources":["app-tools/README.md","packages/app-shell/README.md","nimi-cognition/README.md"]} -->

# 术语表

用户在 **Home** 管理电脑上的 AI 资源，在应用内的 **Nimi Center** 选择使用哪些资源。应用指定**槽位**发起请求，**Runtime** 负责按配置执行。

## 产品与服务

| 术语 | 说明 |
| --- | --- |
| **Nimi** | 由用户掌控、连接不同终端应用的 AI 基础设施。目前提供以个人电脑上的 Runtime 为执行中心的开源、本地优先个人 AI 产品和应用生态。 |
| **Nimi Home** | 可替换的用户入口与控制中心，用于管理 Runtime、模型、App、远程审批与伙伴交互，包含**桌面端 Home**与**网页端 Home**两种形态。 |
| **桌面端 Home（Desktop Home）** | 安装在 Windows x86_64 与 macOS arm64 上的 Electron 客户端（`apps/desktop`），负责本机 AI 配置、App 托管、开发者模式以及 Tier-2 远程来源确认。 |
| **网页端 Home（Nimi Home Web）** | 官方站点 `apps/web`（`nimi.ai`）下的 `/account` 已登录控制中心，提供账号安全设置、世界与角色探索、已发布网页 App 启动、主 Runtime 连接及经认证的 `official_manager` 远程管理。 |
| **Realm** | 外部服务端生态平台（不包含在当前公开代码库中），负责账号身份、OAuth、社交图谱、人类直聊、持久化角色、世界（`WorldCore`）、主 Runtime 绑定与 WebRTC 信令。 |
| **Runtime** | 运行在用户 PC 上的 Go 守护进程与 CLI（`runtime/`），负责本地/云端/外部 AI 执行、Connector、Loadout、槽位化 `AIConfig`、`LocalAgent` 执行、App 私有存储、受保护会话、远程直连 WebRTC 与本地审计。 |
| **Cognition** | 通过进程内桥接嵌入 Runtime 的独立 Go 模块（`nimi-cognition/`），负责 `LocalAgent` 长期 **Memory** 与快照绑定的类型化 **Agent Source** 索引。 |
| **主 Runtime（Primary Runtime）** | 绑定到用户账号的单一 PC Runtime，同时服务本机桌面 App 以及已准入的远程网页端和 Android 客户端。 |
| **Avatar（`nimi.avatar`）** | 随桌面安装包提供的具身展示应用，通过受保护会话以 Live2D 或 VRM 形象呈现 `LocalAgent` 并完成本地口型同步。 |
| **织羽（Zhiyu）** | 多载体伙伴参考应用（`apps/zhiyu`），在桌面端、网页端和 Android Capacitor 上复用同一套 React 界面。 |
| **Harness** | 参考 PC 工作区执行体应用（`apps/harness`，声明 `agent.body.pc`），负责受监督的本地工作区步骤执行，并同时消费与提供应用集成能力。 |

## App 架构与 Carrier

| 术语 | 说明 |
| --- | --- |
| **App Shell（`@nimiplatform/app-shell`）** | 框架无关的 Shadow DOM 平台壳层（`<nimi-shell>`、`<nimi-model-pill slot-id>`、可显示连接状态的 Nimi Center 侧边入口、隧道预加载桥接及 `./mobile` Android Capacitor 插件）。普通 App 无需引入 React 或 Kit。 |
| **Nimi Center** | `@nimiplatform/app-shell` 内置的统一控制面板（`shell.openCenter()`），集中承载账号连接、清单 `ai_slots` 配置与伙伴设置，App 无需自建模型抽屉。 |
| **Kit（`@nimiplatform/kit`）** | 可选的 React 19 + Tailwind v4 基础组件与功能套件（`chat`、`avatar`、`agent-center`、`model-config`、`generation`）以及 Electron/Rust 受保护本地宿主设施。 |
| **Carrier** | `nimi.app.yaml` 中 `carriers` 声明的运行承载形态：**`managed-web`**（默认沙箱化通用桌面网页包）、**`native`**（原生 Electron 桌面 App）、**`web`**（Hosted Web `*.nimi.xyz` 或独立 HTTPS 网页）、**`mobile`**（Android Capacitor）。 |
| **Hosted Web** | 由 Nimi 边缘节点托管静态 `web` 应用不可变 ZIP 发布包的形态（`https://<slug>.nimi.xyz`），通过 Cloudflare `HTMLRewriter` 自动注入 App Shell 启动脚本。 |
| **PC App Tunnel（`pc-app-tunnel`）** | 基于第二条 WebRTC 数据通道（`nimi-app-tunnel-v1`，DC2）的直连隧道，允许已准入远程网页或移动端按路由白名单访问 PC 本地 App 后端，无需 TURN/中继，需在 `app_access` 声明 `remote.tunnel`（Tier-2）。 |
| **Nimi App Registry** | 记录产品、来源与版本审核信息的 [GitHub 公开注册表](https://github.com/nimiplatform/nimi-app-registry)。发布者保留自己的仓库和不可变 GitHub Release。见[发布指南](/zh/ship/)。 |
| **Storefront v2** | 面向商店展示的多语言清单规范（`metadata.storefront.schema_version: 2`、`locales.<lang>`、`NIMI_APP.md`），通过 `nimi-app check/pack --storefront` 校验与打包。 |

## 应用之间如何协作

| 术语 | 使用场景 |
| --- | --- |
| [集成（`integration.consume` / `integration.provide`）](/zh/runtime/integrations) | 在应用与外部服务（如 MCP）之间消费或提供类型化操作。消费方通过 `listCatalog` / `invoke` 调用；本机桌面提供方通过 `registerProvider` 注册，并依据 Runtime 签发的 `consumerRef` 隔离不同调用方的数据。 |
| **`consumerRef`** | Runtime 在每次集成调用中签发给提供方的账号级调用方标识，供提供方按调用方隔离业务对象权限。 |
| [应用活动（App Activity）](/zh/runtime/integrations#activity) | 发布状态或待办，让用户回到原应用查看具体对象。 |
| [伙伴工作（Agent Work）](/zh/runtime/agents-and-memory#agent-work) | 请指定伙伴使用应用提供的材料和工具参与工作。应用管理流程并判断任务是否完成。 |
| **应用执行体（App Body，`agent.body.app`）** | 面向单个应用作用域的可替换执行体，用于让 `LocalAgent` 在受限范围内驱动应用动作（对应 PC 工作区级的 `agent.body.pc`）。 |

## AI 执行与配置

| 术语 | 说明 |
| --- | --- |
| **AI 槽位（`ai_slots`）** | 在 `nimi.app.yaml` 中声明的语义化槽位（`^[a-z][a-z0-9_-]{0,31}$`，如 `main`），绑定到 29 项规范能力 ID 之一，并可配置 `local_only` 与 `allowed_routes` 约束。 |
| **Loadout** | 本机执行方案，将经完整性校验的本地模型权重与推理参数组合并绑定到某项规范能力，由桌面端 Home 管理。 |
| **Connector** | 由 Runtime 托管在操作系统受保护存储中的云端服务商凭据与端点绑定（API Key、OAuth/订阅型连接器或 OpenAI 兼容端点）。 |
| **外部执行器（External Executor）** | 登记到 Runtime 的外部本地、局域网或远程推理服务（如 Ollama、ComfyUI），以 `external` 路由供 App 通过标准能力契约消费。 |

## `WorldCore` 与 `LocalAgent` 关键字段

| 实体 / 字段 | 说明 |
| --- | --- |
| **`WorldCore`** | Realm 中的核心世界记录，字段包含 `id`、`schemaVersion`、`contentRevision`、`contentHash`、`origin`、`visibility`（`private \| unlisted \| public \| system`）、`lorebookDeclaration`、`core`、`createdAt`、`updatedAt`、`creatorId`。 |
| **`baseContentHash`** | 对 `WorldCore`、`WorldCharacter` 或 `PersonaCharacter` 执行 `replace` 时必填的乐观并发校验哈希，必须与 Realm 当前 `contentHash` 匹配。 |
| **OASIS** | 平台唯一拥有的系统主世界（`system` 可见性），在协议中作为跨世界星型中转与默认回退锚点。 |
| **`LocalAgent`** | 从已获取的 Realm `PersonaCharacter` 或 `WorldCharacter` 在本机 Runtime 实例化的伙伴，其大脑与对话归属 Runtime，长期记忆归属 Cognition。 |
| **`agentHandle`** | Runtime 为单个 App 会话及代次签发的不透明**会话级句柄**（`agent_ref_...`）。接收交接的 App 绝不把其他 App 的句柄当作权限凭据，而是在自身会话内重新解析。 |
| **`conversationAnchorId`** | 将多个已授权界面关联到 `LocalAgent` 唯一持久化 Runtime 对话的定位标识，仅作定位用途，不是访问凭据。 |

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/platform/product-lifecycle.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/product-lifecycle.authority.yaml)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
- [`nimi-cognition/README.md`](https://github.com/nimiplatform/nimi/blob/main/nimi-cognition/README.md)

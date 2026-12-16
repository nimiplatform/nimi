<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.p-appacc-002"],"sources":["runtime/internal/localappop/contract.go","sdks/typescript/core/app/local-app-runtime-platform-conversation.ts","kit/features/avatar/src/host-handoff-port.ts"]} -->

# 在应用里与同一位伙伴合作

换个应用继续聊天，和请伙伴帮忙整理一份文档，需要的权限不同。续聊时打开已有对话。整理文档时，可以通过 `agent.work` 提供相关材料和工具。应用可以保留工作结果，不会因此获得读取聊天记录的权限。

- **角色**（`PersonaCharacter` 或 `WorldCharacter`）的设定和来源由 Realm 管理。
- **本机伙伴**（`LocalAgent`）由 Runtime 根据经过验证的 Realm 来源在用户电脑上创建。Runtime 管理伙伴的行动、对话和日常活动，Cognition 分别保存每位伙伴的长期记忆。

## 如何选择对应机制

| 业务需求 | 所属概念 / 分层 | `app_access` 与 SDK 入口 |
| --- | --- | --- |
| 直接调用模型（文本、图像、语音、OCR 等） | **AI 能力（AI Capability）** | `runtime.consume` → `client.ai.*` |
| 在应用内延续已有伙伴的对话 | **本机伙伴对话（LocalAgent Conversation）** | `agent.local` → `client.agents`、`client.conversation` |
| 请伙伴带着应用工具完成一项有边界的工作 | **伙伴委派任务（Agent Work）** | `agent.work` → `client.agentWork` |
| 调用其他应用或 MCP 服务开放的操作 | **应用集成（Integration）** | `integration.consume` / `integration.provide` → `client.integration` |
| 让伙伴在应用作用域内执行操作 | **应用执行体（App Body）** | `agent.body.app` |
| 充当可替换的 PC 工作区执行体（如 Harness） | **PC 执行体（PC Body）** | `agent.body.pc` |
| 查看或维护单伙伴隔离的长期记忆 | **Cognition（位于 PC Runtime）** | `agent.configure` → `client.agentConfigure` |
| 创作权威角色档案与世界设定 | **Realm** | `realm.data` → `client.realm.{worldCore,personaCharacter}` |

[比较应用权限](/zh/reference/app-access)或[看看用户如何交接任务](/zh/desktop/conversations)。

## 对话锚点（Conversation Anchor）

每个 `LocalAgent` 在 Runtime 中维护一条持久化的主 **Conversation**，以 `conversationAnchorId` 标识：

- **定位作用**：把不同界面连接到同一条持续对话上。无论在 Nimi Home、织羽（Zhiyu）、Avatar 还是其他已授权 App 中互动，已提交的对话轮次始终连续。
- **不是访问凭据**：仅凭 `conversationAnchorId` 无法获得调用权限；Runtime 会在每次调用时重新校验调用方的受保护 App 会话、账号身份以及声明的 `app_access` 权限域。
- **只保存已提交历史**：未发送的草稿、被中断的半截流式输出和窗口滚动位置都只留在当前界面本地，不会改写 Runtime 中已提交的对话记录。

## 跨界面连续性与会话级句柄

跨窗口、跨 App 的体验连续性来自 Runtime 统一托管对话状态，而不是客户端之间互相拷贝缓存。

当某个 App 通过 `client.agents` 列出可用伙伴时，Runtime 会为**当前 App 会话及当前会话代次**签发一个不透明的 **`agentHandle`**（格式为 `agent_ref_...`）：

- **严格绑定当前会话**：签发给某个 App（如桌面端 Home）的 `agentHandle` **不能直接作为另一个 App 会话中的操作凭据**。
- **跨 App 交接规则**：当一个界面将伙伴交接给另一个界面（例如从 Home 拉起 **Avatar**，或在 **织羽（Zhiyu）** 中继续对话）时，传入的 `agentHandle` 仅作为非可信的目标提示，连同 `conversationAnchorId` 一起递交。接收方 App（如织羽或 Avatar）必须先校验自身的无凭据受保护会话，并在**自己的会话内**重新向 Runtime 解析出当前会话专属的 `agentHandle`，再发起后续调用。
- **断线重连**：发生会话轮换或网络断开后，App 必须重新向 Runtime 申请有效句柄，不能复用过期句柄或直接传递原始 `agentId`。
- **界面局部状态**：窗口尺寸、渲染上下文、本地音频播放器状态和输入框草稿始终归属各自界面，不进入 Runtime 权威状态。

## 跨世界身份

无论用户进入哪个世界或使用哪款 App，角色的身份与所有权始终锚定在 **Realm**：

- 各个世界与 App 可以执行各自的局部场景规则和准入策略，但不能伪造角色身份，也不能在未经所有者授权的情况下改写 Realm 中的核心设定。
- 每个 Agent 的长期记忆严格隔离在用户 PC Runtime 内部的 **Cognition** 中，不会自动上传到 Realm，也不会在不同 Agent 之间串库。
- 由 App 编写的业务指令、自定义技能与工作流产物走专属业务和工作契约（`agent.work`、`agent.body.pc`），不会混入角色的核心设定或日常对话主链。

## 参与权限域

App 在 `nimi.app.yaml` 中按最小权限原则声明 `app_access` 域，Runtime 在每次 RPC 入口逐项核验：

| 权限域 | 允许的操作范围 | 边界说明 |
| --- | --- | --- |
| `agent.acquire` | 列出可用角色来源，并将角色来源连接并实例化为 `LocalAgent`（`character-source.list`、`character-source.connect`）。 | 仅覆盖获取流程，不隐含对话或配置权限。 |
| `agent.local` | 列出已授权的 Agent、读取介绍、打开并发送/中断对话轮次、上传或读取对话附件与语音、使用 Agent Realtime、订阅具身状态事件以及操作 Agent 会话。 | 不暴露 Cognition 私有记忆管理、共享 `AIConfig` 修改、系统提示词或服务商凭据。 |
| `agent.configure` | 查看与修改 `LocalAgent` 共享 `AIConfig`、自主性配置、对话上下文、呈现提交以及 Cognition 长期记忆管理（`inspect`、`correct`、`forget`、`setEnabled`、`deleteAll`）。 | 不覆盖本机全局 Loadout 管理（由 Home 与 Runtime 独立管控）。 |
| `agent.work` | 发起、查询、取消、订阅受限的 `LocalAgent` 工作流任务，并回传工具执行结果（`client.agentWork`）。 | 业务流程归 App 自身负责，工具调用与普通对话历史隔离。 |
| `agent.body.pc` | 注册并运行可替换的 PC 工作区执行体（注册、心跳、Outbox 订阅与确认、副作用授权、步骤流与状态回报），例如 **Harness** 所使用的权限。 | 若清单声明 `accepts_pc_work_handoff: true`，必须同时具备可安装的桌面载体（`native` 或 `managed-web`）。 |

其余细分域——包括 `agent.body.app`（App 级执行体）、`agent.utopia.read` / `agent.utopia.manage`（自主栖息地），以及扩展 `agent.local` 可见性的补充域 `agent.session.manage` 和 `agent.companion`——详见完整的 [App 权限参考](/zh/reference/app-access)。

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`.nimi/spec/runtime/agent-service.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-service.authority.yaml)
- [`.nimi/spec/runtime/memory-world.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/memory-world.authority.yaml)
- [`runtime/internal/localappop/contract.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/localappop/contract.go)
- [`sdks/typescript/core/app/local-app-runtime-platform-conversation.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-conversation.ts)
- [`kit/features/avatar/src/host-handoff-port.ts`](https://github.com/nimiplatform/nimi/blob/main/kit/features/avatar/src/host-handoff-port.ts)

<!-- nimi-docs: {"authority":["definition.nimi.platform.core-protocol.app-operation-contract","rule.nimi.platform.core-protocol.p-proto-021","rule.nimi.platform.app-ecosystem.p-appacc-001","rule.nimi.platform.app-ecosystem.p-appacc-002","rule.nimi.runtime.security-core.r087"],"sources":["runtime/internal/appaccess/declaration.go","runtime/internal/localappop/contract.go","runtime/internal/services/app/local_app_session_kernel.go","app-tools/lib/app-access-declaration.mjs"]} -->

# 在 `nimi.app.yaml` 中声明应用权限

只声明应用用到的 `app_access` 权限。以笔记为例，保存私有草稿可以用基础操作。要生成摘要，再声明 `runtime.consume` 和[文本槽位](/zh/reference/capabilities)。要发布审阅提醒，增加 `app.activity`。

Home 显示应用所需的权限。Runtime 每次调用都核对当前生效的清单、已验证的应用身份与会话。若缺少对应权限域，会返回 `LOCAL_APP_OPERATION_UNAVAILABLE`。请先更新清单和应用注册，再试一次。

[远程接入](/zh/runtime/account-and-session)和[集成授权](/zh/runtime/integrations)还有额外要求。例如，声明了 `integration.consume` 的远程应用需要用户在 PC 上确认来源，并单独授权对应目标与操作。

## 基础操作（无需声明）

以下 10 项 App 私有存储操作属于**基础（`base`）**类别，只要拥有有效 App 会话即可使用，即使 `app_access: []` 也自动允许：

- **App 私有 JSON 存储（3 项）**：`runtime.app-storage.json.{read,write,remove}`
- **App 私有二进制资产存储（7 项）**：`runtime.app-storage.asset.{stat,list,write,read,remove,move,reveal}`（其中 `reveal` 仅限桌面端，不包含在远程便携客户端子集中）

## 全部 18 个受支持的 `app_access` 权限域

Runtime 共支持 **16 个操作归属域** 以及 **2 个补充扩展域**（`agent.session.manage`、`agent.companion`，用于在 `agent.local` 之上扩展会话或伙伴路由可见性，不附带内置特权）：

| 权限域 | 远程准入级别 | Runtime 操作数 | 覆盖范围 |
| --- | :---: | :---: | --- |
| `runtime.consume` | **Tier-1** | 32 | AI 流式文本轮次（`text-turn.stream`）、`scenario.execute`、`scenario-job.*`、AI 资产（`read`、`upload`、`upload-stream`、`adopt-to-app-storage`）、音色资产（`voice-assets.{list,delete}`）、AI 实时会话、视频会话、视觉会话，以及 App `ai-config.*`（`get`、`overwrite`、`options.list`、`seed-from-account-default`、`slot.delete`）。 |
| `realm.data` | **Tier-1** | 25 | `WorldCore`（`list`、`get`、`create`、`replace`、创建资格）、`WorldCharacter`（`list`、`get`、`create`、`replace`）、`WorldEntity`（`list`、`get`、`create`）、`WorldRelationship`（`list`、`get`）、`PersonaCharacter`（`list-owned`、`get-owned`、`create`、`replace`、`delete`）、Realm 聊天列表及受限 Realm 实时通道（`open`、`subscribe`、`ack`、`close`）。 |
| `app.activity` | **Tier-1** | 7 | Home 活动/待办卡片（`put`、`list`、`subscribe`、`mark-read`、`open`）与打开请求交接（`open-request.subscribe`、`open-request.complete`）。 |
| `remote.tunnel` | **Tier-2** | 3 | PC App 隧道操作（`tunnel.serve`、`tunnel.status.get`、`tunnel.wake.request`）；启用 `remote_access.mode: pc-app-tunnel` 时必填。 |
| `agent.acquire` | **Tier-2** | 2 | 角色来源发现与获取（`character-source.list`、`character-source.connect`）。 |
| `agent.local` | **Tier-2** | 31 | LocalAgent 引用列表与介绍、主对话生命周期（`open`、`turn.send`、`turn.interrupt`、`events.subscribe`、`snapshot.get`、`message.read`、`follow-up.cancel`、`attachment.upload`、`artifact.read`、`voice.transcribe`、`voice.render`）、Agent Realtime（`open`、`input.append`、`events.subscribe`、`status.get`、`output.interrupt`、`close`）、具身状态（`snapshot.get`、`events.subscribe`）和本机桌面展示请求，以及 Agent 会话操作（`route-submit`、`split-redirect`、`get`、`list`、`update`、`delete`、`overview.watch`、`brain-events.subscribe`、`brain-turn.stop`）。 |
| `agent.embodiment` | 仅本机桌面 | 1 | 通过 `client.embodiment.receive` 接收[指定伙伴的展示关系](/zh/avatar/)、作品与获准语音。需声明 `embodiment_formats`。 |
| `agent.session.manage` | **Tier-2** | *(补充域)* | 扩展 `agent.local` 下非特权 `AgentSessionService` 的可见性，不携带内置特权。 |
| `agent.companion` | **Tier-2** | *(补充域)* | 扩展 `agent.local` 下的伙伴路由可见性，不携带内置特权。 |
| `agent.configure` | **Tier-2** | 14 | Agent 管理快照、共享 LocalAgent `ai-config.*`、自主性快照与更新、对话上下文更新、呈现提交，以及 Cognition 长期记忆管理（`inspect`、`correct`、`forget`、`switch`、`delete`）。 |
| `agent.work` | **Tier-2** | 8 | 受限的 LocalAgent 工作流任务（`reference.list`、`start`、`get`、`status.get`、`tool-calls.list`、`tool-result.submit`、`cancel`、`events.subscribe`）。 |
| `agent.body.pc` | **Tier-2** | 8 | 可替换 PC 工作区执行体（`register`、`heartbeat`、`unregister`、`outbox.subscribe`、`outbox.ack`、`side-effect.authorize`、`step.stream`、`projection.report`）；声明 `accepts_pc_work_handoff: true` 时必填。 |
| `agent.body.app` | **Tier-2** | 8 | 可替换 App 级执行体（同上 8 项操作，限定在 App 域内）。 |
| `agent.life.read` | 仅本机桌面 | 1 | 本机 App 通过 `client.lifeSpace.snapshot()` 查看当前生活空间。 |
| `agent.life.manage` | 仅本机桌面 | 1 | 本机 App 通过 `client.lifeSpace.update()` 更新空间设置。此权限不包含读取快照。 |
| `integration.consume` | **Tier-2** | 7 | 查找和调用集成（`catalog.list`、`connection.list`、`call.invoke`、`call.get`、`call.list`、`call.cancel`）。`snapshots.subscribe` 供符合条件的远程客户端使用。 |
| `integration.provide` | **Tier-2** | 4 | 在有效的本机 PC 宿主会话中提供操作（`provider.register`、`provider.unregister`、`provider.poll`、`provider.complete`）。 |
| `integration.manage` | **Tier-2** | 8 | 仅限桌面端 Home，管理连接、权限与设置流程（`management.get`、`connection.put`、`connection.remove`、`permission.set`、`connection.setup.*`）。 |

## 远程准入分层（Tier-1 与 Tier-2） {#remote-tiers}

远程网页端与 Android 客户端通过 Realm 完成认证后，按来源角色与声明的 `app_access` 权限域划分两级准入：

| 准入级别 | 适用来源与权限范围 | 审批与绑定行为 |
| --- | --- | --- |
| **Tier-1（自动准入）** | 仅声明 `{runtime.consume, realm.data, app.activity}` 的普通 `app` 来源 | 在主 PC 绑定匹配、用户完成登录同意、来源未被 PC 暂停且 WebRTC 直连可达时自动放行，无需额外到电脑端确认。 |
| **Tier-2（需 PC Home 确认）** | `official_manager`（Home 网页端 `/account/runtime`）、声明 `remote.tunnel` 的来源，或声明 Tier-1 之外权限域（`agent.*`、`integration.*`）的来源 | SDK/App Shell 停留在 `'awaiting-pc-approval'` 阶段（对应 Realm 线协议状态 `awaiting_pc_approval`），直到用户在主电脑 **Nimi Home → 连接与接入** 中显式确认一次（`ConfirmRemoteSource`）。正常重连复用有效确认；来源或权限发生实质变更后需重新确认。涉及 `remote.tunnel` 时，确认严格绑定到单个已安装目标的精确 `launch_selector` 与声明的 `remote_access.routes`。 |

## 声明校验与错误码处理

- **格式约束**：`app_access` 中每项必须是去重、非空、无首尾空白的 UTF-8 字符串，单条上限 128 字节（`runtime/internal/appaccess/declaration.go`），重复或非法条目直接校验失败。
- **未知项惰性保留**：当前代次不认识的域名会在原始声明中保留，但不会激活任何 Runtime 操作，绝不会放宽权限。
- **按声明派生的错误码区分**：
  - **`LOCAL_APP_OPERATION_UNAVAILABLE`**：所调操作依赖的 `app_access` 权限域未被当前生效的声明代次覆盖。请在 `nimi.app.yaml` 中补齐对应域、重新执行 `sync` 与 `check`、更新或重新注册应用并建立新会话——不要让用户去 Home 里找不存在的逐项开关。
  - **`LOCAL_APP_SESSION_REVOKED`**：受保护会话已过期、被撤销，或因注册与声明代次更新而失效；请重新建立会话。
  - **`LOCAL_APP_ACCESS_DENIED`**：调用方断言校验未通过当前会话或访问边界。
- **集成操作授权**：调用外部或应用托管的集成资源时，除声明 `integration.consume` 外，还需具备按连接授予的操作许可（未授权时返回 `reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE'`，并在 `asNimiError(error).details?.reasonMetadata?.integration_reason` 或 `error.message` 中携带 `'INTEGRATION_PERMISSION_REQUIRED'`）。

## Source Basis

- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/runtime/security-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/security-core.authority.yaml)
- [`runtime/internal/appaccess/declaration.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/appaccess/declaration.go)
- [`runtime/internal/localappop/contract.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/localappop/contract.go)
- [`runtime/internal/services/app/local_app_session_kernel.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/app/local_app_session_kernel.go)
- [`app-tools/lib/app-access-declaration.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-access-declaration.mjs)

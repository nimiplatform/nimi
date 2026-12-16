# Nimi Runtime 如何执行应用请求

用户在手机的阅读器里点了“生成摘要”，就可以使用主电脑上配好的模型。应用通过 TypeScript SDK 提交文本，Runtime 核验会话和权限，按用户配置选择模型，返回结果。怎样展示摘要、是否保存，仍由阅读器决定。

## 沿着一次请求查找

| 问题 | 指南 |
| --- | --- |
| 谁能连接这台电脑？ | [账号、会话与远程接入](/zh/runtime/account-and-session) |
| 使用哪个模型，内容会发到哪里？ | [29 项 AI 能力](/zh/reference/capabilities) · [本机模型](/zh/runtime/local-models) · [云服务与外部执行器](/zh/runtime/connectors-and-providers) · [出站检查](/zh/runtime/ai-risk-control) |
| 怎样中止回复，断线后如何找回任务？ | [流式输出、异步任务与实时会话](/zh/runtime/streaming) |
| 怎样保留图像、音频和自定义音色？ | [媒体输入与结果](/zh/runtime/multimodal) · [音色资产](/zh/runtime/voice-asset-lifecycle) |
| 能请已有伙伴参与工作，或调用另一个应用吗？ | [伙伴工作与记忆](/zh/runtime/agents-and-memory) · [集成与应用活动](/zh/runtime/integrations) |
| 如何在电脑上排查一次失败的调用？ | [本机诊断](/zh/runtime/audit-local) · [启动与配置](/zh/runtime/cli-and-config) |

要动手实现，先看[从应用发出第一次请求](/zh/sdk/first-ai-call)。Go 守护进程和命令行工具位于 `runtime/`，下方架构图和服务表方便贡献者追踪 SDK 背后的实现。

## 系统分层架构

```text
+-----------------------------------------------------------------------------+
|  客户端与 App                                                                |
|  - 桌面端 Nimi Home 及 native / managed-web App（受保护本地 IPC / NAPI）      |
|  - Hosted Web、自托管 Web 与 Android App        （直连 WebRTC DC1/DC2，仅 STUN）|
+--------------------------------------+--------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
|  Nimi Runtime（Go 守护进程 — proto/runtime/v1/ 下共 21 个 gRPC 服务）        |
|                                                                             |
|  [身份与安全]   账号登录 / 受保护会话 / JWT 校验 / 远程直连与隧道             |
|  [AI 执行面]    L1 媒体托管 -> 不可变 ResolvedAssembly -> L2 协议方言        |
|  [LocalAgent]   会话锚点 / Utopia 自主生活 / agent.work / 跨载体编排          |
|  [App 载体面]   应用包管理 / 私有存储 / 活动流 / 开发者模式                   |
|  [生态与运维]   应用互调 / MCP / 消息集成 / 本地审计 / 健康观测 / 服务控制    |
+------------------+-----------------------------------+----------------------+
                   |                                   |
                   v                                   v
+--------------------------------------+  +-----------------------------------+
|  算力执行后端                         |  |  内嵌与外部领域                    |
|  - 本地托管引擎：llama.cpp、sd.cpp、  |  |  - Cognition（进程内 Go 模块）：   |
|    语音/音频工作进程、spaCy NLP       |  |    长期记忆库 + Agent Source 库    |
|  - 外部执行器：Ollama、ComfyUI        |  |  - Realm（外部平台服务）：         |
|    （同机、局域网或云端）             |  |    账号 OAuth、世界、角色、信令     |
|  - 云端 Connector：49 种服务配置      |  |                                   |
+--------------------------------------+  +-----------------------------------+
```

Realm 仅负责账号身份、世界、角色与 WebRTC 信令——AI 提示词、输出与文件只在客户端与用户主 PC Runtime（以及用户自选的模型服务）之间流转，从不经过 Realm 转发。

## 贡献者参考：完整 gRPC 服务地图（21 个服务）

全部 Runtime 线协议契约定义在 `proto/runtime/v1/*.proto`。普通第三方 App 应通过 `@nimiplatform/sdk` 的类型安全接口调用能力，无需直接拼装 gRPC；桌面端 Home 与受信任宿主通过受保护本地通道访问管理类服务。

| 领域 | gRPC 服务 | Proto 文件 | 核心职责 |
| --- | --- | --- | --- |
| **AI 执行** | `RuntimeAiService`（30 RPC） | `ai.proto` | 槽位化 `AIConfig`、`StreamLocalAppTextTurn`、同步 Scenario、持久化 Scenario Job、产物读写、音色资产与调度探测 |
| **AI 执行** | `RuntimeAiRealtimeService`（6 RPC） | `ai_realtime.proto` | 双向实时交互会话（`OpenRealtimeSession`、输入追加、控制指令、事件流、打断与关闭） |
| **AI 执行** | `RuntimeAiVisualSessionService`（5 RPC） | `ai_realtime.proto` | 连续视觉会话（`OpenVisualSession`、输入追加、打断、关闭与事件流） |
| **AI 执行** | `RuntimeAiVideoSessionService`（4 RPC） | `ai.proto` | 面向视频帧的实时处理会话（`OpenVideoSession`、`SubmitVideoSessionFrame`、`ReadVideoSessionResult`、`CloseVideoSession`） |
| **AI 执行** | `RuntimeArtifactService`（3 RPC） | `artifact_service.proto` | 产物字节读写以及生成语音产物的清理 |
| **本地算力** | `RuntimeLocalService`（46 RPC） | `local_runtime.proto` | 本机 Loadout、ModelAsset 导入与校验、本地目录与传输、依赖环境任务、产品控制数据根与硬件画像 |
| **云端与外部执行器** | `RuntimeConnectorService`（11 RPC） | `connector.proto` | 云端 Connector 增删改查、密封凭据保管、连通性测试、实时模型发现与厂商目录 |
| **云端与外部执行器** | `RuntimeExternalExecutorService`（9 RPC） | `external_executor.proto` | 显式注册的 Ollama 与 ComfyUI 执行器管理、健康探测、目标发现与工作流模板保存 |
| **身份与会话** | `RuntimeAccountService`（10 RPC） | `account.proto` | 回环 OAuth 登录/登出、账号切换、离线延续、Realm 代理调用与主 Runtime 绑定准备 |
| **身份与会话** | `RuntimeAuthService`（5 RPC） | `auth.proto` | 受保护桌面端与本地 App 会话开启、续期、进程重绑与会话结束等待 |
| **身份与会话** | `RuntimeRemoteAccessService`（12 RPC） | `remote_access.proto` | WebRTC 直连通道（`nimi-runtime-v1`）、两级来源准入、PC App 隧道（`nimi-app-tunnel-v1`）与按安装实例控制的远程唤醒 |
| **LocalAgent** | `RuntimeAgentService`（74 RPC） | `agent_service.proto` | LocalAgent 实例化、持久对话、Utopia 自主生活、`agent.work`、实时语音、形象表现、共享 `AIConfig` 与 Cognition 记忆管理 |
| **LocalAgent** | `AgentSessionService`（19 RPC） | `agent_session.proto` | 跨载体（Body）会话路由、PC 工作移交接收端（`agent.body.pc`）、载体心跳、发件箱投递与副作用授权 |
| **App 载体** | `RuntimeAppService`（21 RPC） | `app.proto` | 受保护 App 启动与进程绑定、App 私有 JSON 与二进制资产存储、产物保存、跨 App 消息（`SendAppMessage` / `SubscribeAppMessages`） |
| **App 载体** | `RuntimeAppPackageService`（17 RPC） | `app.proto` | 官方目录与本地应用包的安装、修复、更新、卸载及任务队列控制 |
| **App 载体** | `RuntimeAppActivityService`（8 RPC） | `app_activity.proto` | 账号级 App 活动与待办流发布、变更订阅、已读标记与跨 App 打开跳转 |
| **App 载体** | `RuntimeDevelopmentService`（9 RPC） | `development.proto` | Runtime 托管的开发者模式、本地开发项目注册与回环 WebRTC 开发桥接 |
| **生态集成** | `RuntimeIntegrationService`（19 RPC） | `integration.proto` | 外部集成调用与快照订阅、App 托管的集成提供方、MCP/消息平台连接向导与操作级授权 |
| **生态集成** | `RuntimeRealmRealtimeService`（6 RPC） | `realm_realtime.proto` | Runtime 代理的 Realm 实时通道、会话列表、事件订阅与确认 |
| **运维与审计** | `RuntimeAuditService`（9 RPC） | `audit.proto` | 运行健康状态、桌面端 AI 活动快照、用量汇总、云端历史记录、脱敏审计列表与流式导出 |
| **运维与审计** | `RuntimeServiceControlService`（3 RPC） | `runtime_service_control.proto` | 受控服务重启、停止与服务状态查询 |

## 相关文档

- [SDK 总览](/zh/sdk/)
- [平台基础协议](/zh/platform/protocol)
- [故障排查](/zh/start/troubleshooting)

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`proto/runtime/v1/ai.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/ai.proto)
- [`proto/runtime/v1/local_runtime.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/local_runtime.proto)
- [`runtime/README.md`](https://github.com/nimiplatform/nimi/blob/main/runtime/README.md)

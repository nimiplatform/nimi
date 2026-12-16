<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.runtime.remote-access.direct-transport","rule.nimi.runtime.remote-access.source-admission","rule.nimi.runtime.remote-access.connection-lifetime"],"sources":["sdks/typescript/runtime/remote.ts","runtime/internal/remoteaccess","proto/runtime/v1/remote_access.proto"]} -->

# 应用怎样连接你的电脑

网页应用能登录却生成不了文字时，分开检查三件事。它连接的是哪台电脑？这个来源是否已获得接入授权？选中的模型是否准备就绪？登录成功只能确认身份。

桌面应用使用本机受保护会话。网页和 Android 应用需要通过 WebRTC 直连主电脑。连接成功后，应用只能使用当前会话已授权的操作。[检查模型](/zh/desktop/local-ai)或[排查连接问题](/zh/start/troubleshooting)。

## 本地优先与端对端远程拓扑

```text
桌面端 App（managed-web / native）── 受保护本地宿主 ──┐
                                                      ├── PC Runtime ── 本地引擎 / 云端 / 外部执行器
网页端 / Android App ── 直连 WebRTC（DC1 + DC2）──────┘       │
                         ├─ DC1: nimi-runtime-v1（RPC 与媒体） └── Conversation、App 存储、Cognition
                         └─ DC2: nimi-app-tunnel-v1（白名单 PC App 路由）

Realm：账号身份、主 Runtime 绑定、来源准入资格、WebRTC 信令协调
```

核心传输约束：

- **仅允许直连**：远程传输层（`@nimiplatform/sdk/runtime/remote`）接受 STUN 地址发现，明确拒绝 TURN 和中继候选地址。如果设备之间无法建立直连，链路会直接报错退出，不会降级为云端代理或本地伪 Runtime。
- **不静默切换路由**：Runtime 受理任务时会锁定本次生效的 `AIConfig`。本地路由失败时不会悄悄改走云端；选择云端路由时，仅将当前请求所需的上下文发往用户配置的云端服务商。
- **单一主 Runtime**：当前多设备体验的本质是多个客户端共享同一台账号绑定的主 PC Runtime，不包含跨多台 Runtime 的自动同步或分布式算力联邦。

## 两级远程来源准入

远程浏览器或移动端在连接 PC Runtime 前，用户需先通过官方浏览器登录流程完成身份验证并发现账号的主 Runtime。仅申请 `{runtime.consume, realm.data, app.activity}` 的普通 App 在用户完成交互式授权同意后适用 **Tier-1** 自动准入；`official_manager`、`remote.tunnel` 或更广 `agent.*` / `integration.*` 权限域属于 **Tier-2**，需在 PC Home 显式确认一次（Realm 线协议状态为 `awaiting_pc_approval`，在 SDK 与 App Shell 中映射为连接阶段 `'awaiting-pc-approval'`）——完整分级表见[App 访问权限 — 远程准入分层](/zh/reference/app-access#remote-tiers)。

首次确认绑定在 **账号 + 主 Runtime + 来源修订版本（source revision）** 上。同一账号在其他浏览器或设备上访问同一来源修订版本时可直接复用该确认，不会生成重复的永久授权；一旦来源修订版本更新或新增了 Tier-2 权限，就需要重新审批。

## PC App 隧道、远程唤醒与断连宽限

- **`pc-app-tunnel`（WebRTC DC2）**：当网页端或移动端需要访问运行在用户 PC 上的本地 App 后端接口时，App 需在 `app_access` 中声明 `remote.tunnel`，并在 `nimi.app.yaml` 中配置 `remote_access.mode: pc-app-tunnel` 与精确的 HTTP/WebSocket 路由白名单。流量通过第二条数据通道 `nimi-app-tunnel-v1` 直达本机 App；通配路径（如 `/api/*`）以及敏感前缀（`/api/admin`、`/api/system`、`/api/mcp-servers`、`/api/internal`、`/__nimi`）会在校验阶段直接拒绝。
- **远程唤醒（Remote Wake）**：如果隧道目标 App 当时未在 PC 上运行，已准入的远程客户端可以发起 `RequestRemoteAppWake`。某款已安装 App 是否允许被远程唤醒，完全由用户在 PC Home 中按安装项单独开关控制，清单文件无法自行开启按需唤醒。
- **15 秒断连宽限期**：关闭远程页面或网络抖动仅影响该客户端会话，不会停止 PC Runtime。Runtime 为瞬时网络抖动保留 **15 秒宽限窗口**，超时后才最终拆毁远程连接。连接完成拆毁（或主动断开/撤销权限）后，在途流式生成随之终止；重连后客户端需重新获取最新句柄，系统不会自动重放业务请求。已受理的异步 `ScenarioJob` 则继续按任务观测与取消契约运行。

## 离线托管与降级边界

Runtime 将“本机可信登录身份”与“短期在线 Realm 令牌”解耦，使已完成登录的 PC 在断网或 Realm 不可达时仍可稳定工作：

- **断网后本机仍可继续使用的能力**：
  - 即使 Realm 不可达或在线 Realm 访问令牌在离线期间过期，桌面端 Home 依然可以冷启动并保持可用。
  - 已就绪的本地模型、已授权的 App 私有本地存储，以及 `LocalAgent` 对话和本地长期记忆召回均可照常运行。
  - 已通过官方 Registry 验证安装的 App，在 Registry 不可达时沿用该精确安装目标最近一次已验证的官方准入结果（本地缓存读取和失败的联机检查不会刷新原始审批时间戳）。
- **必须重新联机认证的场景**：
  - 过期、已清空或缺失的在线令牌绝不会发往 Realm、云端账号或远程接入接口，相关请求会明确返回网络不可用或需要重新登录。
  - 如果在线刷新令牌时遇到状态不明的异常（例如发出请求后传输中断、Realm 返回 `5xx` / `408` 无法确认，或重启恢复命中刷新前崩溃屏障），Runtime 会立即清空并隔离可能已轮换的在线令牌，同时保留本机登录身份；恢复在线 Realm 或远程接入只需在 Home 重新完成在线登录。
  - 新设备首次登录、安装或更新新的官方认证 App、主 Runtime 发现以及云端模型推理均依赖在线网络。
- **登出、吊销与 Kill-Switch 即时生效**：
  - 主动登出、切换账号、确认吊销、注销账号或刷新契约失效会同时作废在线凭据与本机身份，并立即阻断受影响的会话。
  - 一旦观测到官方 Registry 下发了 Kill-Switch 或目标记录已被移除，即使后续 Registry 不可达，也会立刻禁止新的启动与绑定。

## 六个基础协议

在平台协议层，跨世界与跨界面的公共语义被抽象为六个边界清晰的基础协议。其中部分已在当前版本落地，其余仍处于规划阶段：

| 基础协议 | 语义职责 | 当前落地状态 |
| --- | --- | --- |
| **Social** | 跨世界共享的关系图谱、好友认可与人际互动规则 | **已在 Realm 启用**，支撑好友关系、联系人与人类直聊。 |
| **Presence** | 参与者的在线状态、可达性与可见性信号 | **已在受限 Realm 实时通道启用**（DirectChat、输入态、收件箱与在线状态）。 |
| **Context** | 共享环境框架与局部场景规则 | **部分启用**：可通过 `realm.data` 读写 `WorldCore` 与角色设定；动态共享场景上下文仍在规划中。 |
| **Timeflow** | 跨世界的时间推进、事件生命周期与时间尺度协调 | **规划中的协议契约**（当前无公开的 Runtime/Realm Timeflow 接口）。 |
| **Transit** | 经由 OASIS 的跨世界路由（`World A -> OASIS -> World B`）与默认回退路径 | **规划中的协议契约**（当前可读取 OASIS `WorldCore`，未启用实时跨世界跳转）。 |
| **Economy** | 协议层的价值流转与交换结构定义 | **规划中 / 未准入**（当前不提供创作者经济、计费、分成或结算接口）。 |

六个基础协议只负责统一表达方式，不赋予任何 App 或世界越权修改底层权威数据的能力：访问某个世界或运行本地代码，都无法绕过 Realm 更改好友关系或越过用户授权。

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`.nimi/spec/platform/remote-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/remote-clients.authority.yaml)
- [`.nimi/spec/runtime/protected-session.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/protected-session.authority.yaml)
- [`sdks/typescript/runtime/remote.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote.ts)
- [`proto/runtime/v1/remote_access.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/remote_access.proto)

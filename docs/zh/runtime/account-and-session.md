<!-- nimi-docs: {"authority":["rule.nimi.runtime.remote-access.source-admission","rule.nimi.runtime.remote-access.primary-control"],"sources":["sdks/typescript/realm/runtime-client.ts","packages/app-shell/src/core/app-session.ts"]} -->

# 账号登录、离线使用与远程访问

用户在电脑上登录后，网页应用仍可能没有连上主机。启用操作前，用 `shell.snapshot.identity.status` 检查登录状态，再看 `shell.scope` 是否已有可用会话。曾在本机完成可信登录的用户可以离线使用已准备好的本地资源。在线访问仍需要有效的 Realm 凭据。

Realm 签发账号身份。电脑上的 Runtime 保管凭据、验证本机应用会话，并接受已授权网页和 Android 应用的 WebRTC 直连。

## 回环 OAuth 与受保护本地会话

桌面端 Home 的渲染进程从不接触原始 Realm 访问令牌或刷新令牌。登录流程由 `RuntimeAccountService` 通过本机回环 OAuth 事务统一编排：

```text
  桌面端 Home            RuntimeAccountService         系统浏览器                Realm
       |                           |                       |                      |
       |-- BeginLogin ------------>|                       |                      |
       |<-- authUrl + txId --------|                       |                      |
       |-- 打开系统默认浏览器 ------------------------------>|                      |
       |                           |                       |-- 登录 / MFA / Passkey ->|
       |                           |<-- 回环回调授权码 -----|<-- 授权码 ------------|
       |                           |-- 换取令牌并写入受保护 SecretStore ------------>|
       |<-- SessionActive 事件 ----|                       |                      |
```

桌面端 Home 启动 native 或 `managed-web` App 时，Runtime 会为受验证进程打开受保护本地会话（`RuntimeAuthService.OpenLocalAppSession`）：

- **隐式身份推导：** Runtime 直接从受监管对端连接推导当前账号 ID、App ID 以及获批的 `AppAccess` 权限域，App 既无需也不允许携带原始 Bearer 令牌或自报权限。
- **读取会话状态：** `@nimiplatform/app-shell` 在桌面端、网页端和 Android 端统一通过 `shell.snapshot` 区分账号 `identity` 与 `runtime` 连接状态，全程不触碰密钥材料（底层原生 `NimiLocalAppClient` 另提供 `auth.status()`）。

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

export async function ensureSignedIn() {
  const shell = await waitForNimiShell();
  if (shell.snapshot.identity.status !== 'signed-in' || !shell.scope) {
    // 引导用户在 Nimi Center 中完成登录或重连。
    shell.openCenter({ section: 'account' });
    return null;
  }
  return shell.scope.client;
}
```

## 离线延续与刷新结果不明

Runtime 将**已建立的本地信任登录身份**与**短生命周期在线 Realm 令牌**分层管理：

- **断网可用性：** 已登录 PC 断网或在在线访问令牌自然过期后冷启动时，Home 仍保持本地登录态；已授权的本地数据、已准备的本地 Loadout 以及已验证安装的 App（复用该安装目标最近一次官方目录核验记录）均可继续使用。
- **发出前刷新失败：** 后台静默刷新若在请求发出前失败（例如离线），Runtime 会推迟刷新并完整保留可恢复的刷新凭据。
- **刷新结果不明：** 若刷新结果无法确认（例如请求已发出后断网、Realm 返回 `503` 校验不可用，或进程在刷新过程中崩溃重启），Runtime 会立刻清除并隔离可能已轮换的在线令牌而不进行重放，同时维持本地登录身份；此时在线 Realm 与远程访问调用会返回 `online-auth-required`，在 Home 重新以同一账号认证后会保留当前本地会话代次并恢复在线访问。
- **即时硬失效：** 主动登出、切换账号、确认吊销、封禁/注销账号或协议级刷新失效会原子清空在线凭据与本地身份，立刻切断所有活跃 App 会话并中止本地任务。若观察到官方目录的 Kill-Switch，即便设备随后离线也会立即阻断该 App 的再次启动与绑定。

## 远程直连访问（`RuntimeRemoteAccessService`）

Hosted Web（`*.nimi.xyz`）、已准入的自托管外部 Web 应用、Nimi Home 网页端（`/account`）与 Android 客户端通过 WebRTC 数据通道直连用户账号绑定的**主 PC Runtime**（基于 Pion WebRTC v4，仅允许 STUN/STUNS，明确拒绝 TURN 与中继候选）。浏览器或手机端不运行第二个 Runtime。

### 主机 Ed25519 身份密钥

Runtime 在受保护服务 SecretStore 中为当前 Realm 环境与账号生成私有 **Ed25519** 主机密钥。桌面端 Home 通过 `GetPrimaryRuntimeState` 与 `PreparePrimaryRuntime` 发起绑定准备（由 Runtime 用私钥签署 Realm 主机证明，私钥从不离开 Runtime），随后引导用户在官方账号页面确认主 Runtime 归属。

### 两级远程来源准入机制

远程访问在桌面端 Home 中默认关闭，开启后严格按**（账号、主绑定关系、应用来源修订版本）**准入，而非按浏览器 Cookie 或设备 ID 授权。Tier-1 来源在交互式同意绑定 `ownerApprovedBindingId`（禁止静默 `prompt=none`）且未被 PC 暂停（`paused == 0`）时原子自动放行；Tier-2 来源需由用户在桌面端 Home 显式确认（`ConfirmRemoteSource`）——完整权限分级表见[App 访问权限 — 远程准入分层](/zh/reference/app-access#remote-tiers)。

> 说明：Realm 线协议中的待确认状态名为 `awaiting_pc_approval`（下划线），`@nimiplatform/sdk` 与 `@nimiplatform/app-shell` 将其统一映射为连接阶段 `'awaiting-pc-approval'`（连字符）。

### 直连通道（DC1 / DC2）、远程唤醒与 15 秒断连宽限

```text
  网页端 / Android 客户端  <--- 仅 STUN 的 WebRTC 直连 --->  主 PC Runtime
     - DC1: nimi-runtime-v1（协议：nimi-runtime-protobuf-v1）
            类型化 Runtime RPC、流式事件、信用受控资产上传（单对端最多 16 个活跃调用）
     - DC2: nimi-app-tunnel-v1（仅限已批准的 Tier-2 remote.tunnel）
            HTTP 与 WebSocket 隧道帧（OPEN/RESPONSE_HEAD/DATA/CREDIT/RESET/GOAWAY）
            双向字节信用流控（低水位阈值 64-128 KiB，等待上限 256 KiB）
```

- **按安装实例控制的远程唤醒：** 默认禁用。桌面端 Home 可通过 `SetInstalledAppRemoteWakePolicy` 为单个精确 `launch_selector` 启用唤醒，经由 `SubscribeRemoteAppWakeRequests` 接收请求并通过 `ReportRemoteAppWakeResult` 上报结果。若桌面端 Home 当前未订阅唤醒流，`RequestRemoteAppWake` 会立即返回 `DESKTOP_HOME_UNAVAILABLE` 而不会排队假成功。
- **15 秒断连宽限与即时撤销：** 非主动的网络传输断开享有对称的 **15 秒断连宽限窗口**，超时后释放对端资源；而主动暂停来源、权限吊销、账号切换、授权过期或宿主关闭会立刻终止受影响对端、活跃流与隧道。若仅被隧道代理的目标 App 宿主退出，Runtime 只重置 DC2 隧道流而不切断 DC1（`nimi-runtime-v1`）。远程客户端断开绝不会关闭主 PC Runtime，也不会自动重放业务请求。

## 直连 gRPC 参考：Bearer JWT 校验规范（`runtime/internal/authn`）

普通应用无需也不会接触 Bearer JWT。对于接受 `Authorization: Bearer <jwt>` 元数据的直连 gRPC 入口，Runtime 拦截器（`runtime/internal/authn/interceptor.go`、`validator.go`）执行严格的默认拒绝（fail-closed）校验：

| 校验项 | Runtime 实际执行规则 |
| --- | --- |
| **签名算法** | 仅允许 `RS256`（明确拒绝 `alg=none` 及所有非 RSA 算法；RSA 模长不得低于 2048 位）。 |
| **密钥 ID 与 JWKS** | Header 必须包含 `kid`；从 `jwksUrl` 拉取公钥（除回环地址外强制 HTTPS、禁止 HTTP 重定向、响应体上限 1 MiB、缓存 5 分钟 + 容错窗口 2 分钟、1 秒刷新合并）。 |
| **声明与时钟偏差** | 必须包含 `sub`、`iat`、`exp`、`sid` 并匹配 `iss` 与 `aud`；允许时钟偏差 `±60s`；令牌最大生命周期 `24h`。 |
| **原子配置组** | `issuer`、`audience`、`jwksUrl`、`revocationUrl` 四项必须同时配置或同时留空（`ValidateConfigGroup`），缺项即启动失败。 |
| **强制吊销查询** | 验签通过后必须 POST `revocationUrl`（携带 `session_id`、`subject_user_id`、`issuer`、`audience`、`issued_at`、`expires_at`），校验 JSON 中同时存在布尔字段 `active` 与 `revoked`（15 秒有界缓存并合并并发查询）。 |

错误映射表：

| 失败场景 | gRPC 状态码 | 错误原因码 | 可重试 |
| --- | --- | --- | :---: |
| Header 格式错误、验签失败、缺少 `kid`/`sid`、过期或时钟超限 | `Unauthenticated` | `AUTH_TOKEN_INVALID` | 否 |
| 吊销端点返回 `revoked: true` 或 `active: false` | `Unauthenticated` | `SESSION_EXPIRED` | 否 |
| 吊销端点不可达、状态码非 200、非 JSON 或缺少必需字段 | `Unavailable` | `AUTH_REVOCATION_UNAVAILABLE` | 是 |

## 相关文档

- [接入网页端 App](/zh/start/connect-web-app)
- [接入 Android App](/zh/start/connect-android-app)
- [App Shell 与 Nimi Center](/zh/build/app-shell)
- [传输、重试与错误处理](/zh/sdk/transport-and-error)

## Source Basis

- [`.nimi/spec/runtime/protected-session.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/protected-session.authority.yaml)
- [`.nimi/spec/runtime/security-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/security-core.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`.nimi/spec/platform/remote-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/remote-clients.authority.yaml)
- [`proto/runtime/v1/account.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/account.proto)
- [`proto/runtime/v1/auth.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/auth.proto)
- [`proto/runtime/v1/remote_access.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/remote_access.proto)
- [`runtime/internal/authn/validator.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/authn/validator.go)
- [`runtime/internal/authn/interceptor.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/authn/interceptor.go)

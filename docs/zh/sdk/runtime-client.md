<!-- nimi-docs: {"authority":["rule.nimi.sdks.client-core.remote-runtime-carrier","rule.nimi.runtime.remote-access.operation-carrier","rule.nimi.runtime.ai-provider.media-upscale-contract","rule.nimi.runtime.ai-provider.dialect-local-diffusion"],"sources":["sdks/typescript/package.json","sdks/typescript/runtime/remote.ts","sdks/typescript/runtime/remote-app.ts","sdks/typescript/runtime/runtime-local-environment-client.ts","examples/sdk/08-remote-runtime.ts","examples/sdk/09-media-jobs.ts","examples/integrations/standalone-runtime-realm.ts"]} -->

# 选择 Runtime 客户端

在桌面、网页或 Android 应用中加入 AI 功能，先从 `shell.scope.client` 入手。App Shell 负责建立会话。三种环境都可以通过 `NimiAppRuntimeClient` 提交媒体任务、查询进度。

需要自行建立和管理远程连接时，使用 `@nimiplatform/sdk/runtime/remote`。独立取得授权的后端或宿主程序请看下文的独立客户端。

## 1. 本地与跨端 App 客户端（`NimiAppRuntimeClient` / `NimiLocalAppClient`）

普通 App 通过 `@nimiplatform/app-shell` 获取 `shell.scope.client`（`NimiAppRuntimeClient`）。桌面端原生宿主在预加载阶段通过 `createNimiClient({ localApp: { standardShell } })` 构造完整超集 `NimiLocalAppClient`。两者共享同一套 AI、AIConfig、App 存储、Agent、对话、具身（Embodiment）、活动流、集成以及 Realm 世界/角色操作接口，应用层无需接触 Token、Runtime 监听地址或底层 gRPC 传输。

### 媒体异步任务（Scenario Jobs）与统一 `inputs[]` 契约

耗时较长的媒体能力——文生图、ControlNet 条件生图、参考图编辑、图像/视频超分、语音合成与转写、自定义音色创建——均以持久化异步 **Scenario Jobs** 的形式经由 `client.ai.scenarioJobs` 执行。

提交任务前先确保对应能力路由已配置（或由用户在 Nimi Center 中选定）：

<<< ../../../examples/sdk/09-media-jobs.ts#configure

编写媒体任务调用时遵循三条规则：

1. **先上传源字节为 Artifact**：通过 `client.ai.artifacts.uploadStream({ body, mimeType })` 上传媒体字节并传入返回的 `artifactId`，不要传递宿主机文件路径。
2. **所有媒体引用统一放入 `inputs[]` 数组**：
   - **源输入**（`speech-transcribe`、`image-upscale`、`video-upscale`）：`{ role: 'source', mediaKind: 'audio' | 'image' | 'video', ref: { artifactId } }`。
   - **ControlNet 条件图**（`image-generate`）：`{ role: 'control', mediaKind: 'image', ref: { artifactId }, attributes: { controlType: 'canny', strength? } }`。
   - **参考图编辑**（`image-generate`）：`{ role: 'reference', mediaKind: 'image', ref: { artifactId } }`。
3. **持久化任务标识以支持断线恢复**：调用 `submit` 前保存 `clientSubmissionId`，提交后保存 `jobId`，以便断线后通过 `lookupSubmission` / `get` 恢复、按需调用 `cancel(jobId, reason)` 取消，并通过 `client.storage.assets.adoptArtifact` 将大文件产物保存到 App 存储——完整恢复规则见[流式与异步任务](/zh/runtime/streaming)。

完整的上传、ControlNet、参考图编辑、语音与产物保存示例见[多模态媒体](/zh/runtime/multimodal)与[本地模型](/zh/runtime/local-models)。

## 2. 远程直连 WebRTC 客户端（网页端与 Android）

网页端与 Android App 通过 Realm 协调信令，并与当前登录账号的主桌面端 Runtime 建立直连 **Pion WebRTC 数据通道**。按载体选择对应的 `@nimiplatform/app-shell` 入口即可，无需手写底层登录和信令：

- **普通 `web` 与 `managed-web` App**：只导入 `@nimiplatform/app-shell`。开发期由 `nimiAppVitePlugin()` 注入运行时，发布期由 Hosted Web 注入；在这两类载体中导入 `@nimiplatform/app-shell/runtime` 会在构建阶段被拦截。
- **`native` Electron 渲染进程与 `nimi-app` 之外的独立自托管站点**：导入 `@nimiplatform/app-shell/runtime` 在本地注册自定义元素。
- **`mobile` Android Capacitor App**：导入 `@nimiplatform/app-shell/mobile`。

具体配置见[接入 Web App](/zh/start/connect-web-app)和[接入 Android App](/zh/start/connect-android-app)。

若需直接在 SDK 层编排远程接入，由两个子路径协作完成：

- **`@nimiplatform/sdk/realm/runtime-client`**：负责 PKCE 正式来源登录与确认（`prepareRuntimeClientLogin`、`completeRuntimeClientLogin`、`readRuntimeClientSource`），签发作用域受限的 `RuntimeClientSession`。
- **`@nimiplatform/sdk/runtime/remote`**：基于会话建立直连数据通道（`connectRemoteRuntime(session, options)`），返回与 `NimiAppRuntimeClient` 操作面一致的 `RemoteRuntimeAppConnection`。

### 正式远程来源登录

<<< ../../../examples/sdk/08-remote-runtime.ts#login

### 直连主 Runtime

`connectRemoteRuntime` 会校验主 Runtime 绑定与在线状态，建立直连 WebRTC 通道并报告连接阶段（`gathering`、`waiting-for-pc`、`awaiting-pc-approval`、`connecting`、`connected`、`closed`）。常驻界面应在当前会话周期内复用同一连接，并在账号身份、来源版本或主 Runtime 绑定变更时立即关闭重建；纯 STUN 网络与断连宽限细节见[账号与会话认证](/zh/runtime/account-and-session)：

<<< ../../../examples/sdk/08-remote-runtime.ts#connect

### 远程连接的能力边界

普通远程 App（`connection.role === 'app'`）具备完整的跨端 `NimiAppRuntimeClient` 操作面（`ai`、`aiConfig`、`storage`、`agents`、`agentWork`、`agentConfigure`、`conversation`、`embodiment`、`activity`、消费侧 `integration` 及 `realm.{worldCore,personaCharacter}`），且 Runtime 在每次调用时独立校验权限。依赖桌面本机宿主的能力不会出现在远程客户端中：

- `storage.assets.reveal`（打开电脑文件管理器需要原生桌面宿主）
- `ai.videoSessions` 及桌面原生专属的 `realm.chat`、`realm.realtime`、`agentRealtime`、`utopia`
- 远程拉起桌面 App 与宿主管理操作（`official_manager` 属于独立审批的官方管理来源角色，普通 App 无法自行声明）

若已注册的 App 来源包含 `remote.tunnel` 权限，`connectRemoteRuntime` 还可开启第二条隧道数据通道（`enableTunnel`）用于受控的本地 HTTP/WebSocket 转发，参见[网页端与移动端发布](/zh/ship/web-and-mobile)。

## 3. 独立脚本与宿主 Runtime 客户端（`@nimiplatform/sdk/runtime`）

经授权的 Node.js 后台服务、CLI 工具或桌面宿主进程可通过 `@nimiplatform/sdk/runtime` 的 `createRuntime(options)` 构建直连 `Runtime` 客户端，并搭配 `@nimiplatform/sdk/ai` 的 `createNimiRuntimeAIModel` 调用文本生成：

<<< ../../../examples/integrations/standalone-runtime-realm.ts#runtime-client

### 桌面端受保护边界

仅导入 `@nimiplatform/sdk/runtime` 或传入 `appId` 并**不会**获得受管桌面 App 或宿主权限。在非受管宿主的普通 `createRuntime()` 实例上调用受保护的桌面机器接口（如 `runtime.health()`）会直接以 `ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE` 失败返回；通过未认证的本机回环 gRPC 调用 App 专属 RPC 则会触发 `PROTECTED_ORIGIN_ROLE_MISMATCH`：

<<< ../../../examples/integrations/standalone-runtime-realm.ts#protected-boundary

### 仅限宿主使用的本地环境客户端（`createNimiRuntimeLocalEnvironmentClient`）

具备受保护传输权限的桌面宿主（例如 Nimi Home）可通过 `@nimiplatform/sdk/runtime` 导出的 `createNimiRuntimeLocalEnvironmentClient` 呈现与管理本机模型及运行环境：

- 读取 Runtime 托管的模型资源列表、完整性校验结果，以及正在进行的下载或依赖安装任务进度。
- 解析环境安装方案（`mediaCodec` 或指定能力/候选 Loadout 方案），向用户展示显式确认步骤，并执行取消、重试或修复操作。
- 读取本机设备画像并在修改候选 Loadout 时校验版本号（发生版本冲突时重新拉取最新状态）。

`NimiAppRuntimeClient` 与 `NimiLocalAppClient` 均**不提供**本地环境安装接口。普通 App 不应自建模型下载器，也不应通过扫描磁盘目录、Python 虚拟环境或引擎端口猜测状态；当推理返回 `AI_MODEL_NOT_READY` 时，应明确引导用户前往 Nimi Home 完成本地资源准备。模型文件下载完成本身并不等同于已激活 AIConfig 路由或具备推理准入资格。

## Source Basis

- [`.nimi/spec/sdks/client-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/client-core.authority.yaml)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`sdks/typescript/runtime/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/index.ts)
- [`sdks/typescript/runtime/remote.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote.ts)
- [`sdks/typescript/runtime/remote-app.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote-app.ts)
- [`sdks/typescript/runtime/runtime-local-environment-client.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/runtime-local-environment-client.ts)
- [`examples/sdk/08-remote-runtime.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/08-remote-runtime.ts)
- [`examples/sdk/09-media-jobs.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/09-media-jobs.ts)
- [`examples/integrations/standalone-runtime-realm.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/integrations/standalone-runtime-realm.ts)

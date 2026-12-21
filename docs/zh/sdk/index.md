---
aside: false
---

<!-- nimi-docs: {"authority":["rule.nimi.sdks.client-core.remote-runtime-carrier"],"sources":["sdks/typescript/package.json","sdks/typescript/root-client.ts","sdks/typescript/core/app/portable-client.ts","packages/app-shell/package.json","sdks/typescript/adapters/vercel-ai/package.json"]} -->

# 在应用中使用 TypeScript SDK

给现有编辑器加一个“生成摘要”按钮，可以保留原有界面、账号和存储。声明一个 `text.generate` 槽位，让用户在 Nimi Center 选模型，再通过 `shell.scope.client` 调用。用户可为同一槽位选择本地、外部或云端模型，应用无需保存服务商密钥。

[获取第一条回复](/zh/sdk/first-ai-call) · [接入已有应用](/zh/build/#adopt) · [创建新项目](/zh/start/create-an-app)

## 按功能选择接口

| 想实现的功能 | 从哪里开始 |
| --- | --- |
| 逐字显示回复，用户可以随时中止 | [文本生成与取消](/zh/sdk/first-ai-call) · [让用户切换模型](/zh/sdk/ai-config-surface) |
| 从文档提取信息或搜索内容 | [结构化输出、工具、向量与重排](/zh/sdk/tools-and-structured) |
| 继续使用 Vercel AI SDK 7 | [接入 `generateText` 或 `streamText`](/zh/sdk/adapters) |
| 生成图像、转写录音或合成语音 | [提交媒体任务并保留结果](/zh/runtime/multimodal) |
| 邀请已有伙伴参与一项工作 | [使用已授权记忆，保留私聊边界](/zh/runtime/agents-and-memory) |
| 让其他应用使用你的专业能力 | [集成的发现、授权与提供](/zh/runtime/integrations) |
| 重开应用后恢复草稿 | [私有存储与权限](/zh/build/storage-and-access) |
| 编辑世界或角色 | [Realm 与世界数据接口](/zh/sdk/realm-world-client) |
| 断线后恢复工作 | [连接与客户端](/zh/sdk/runtime-client) · [错误处理与测试](/zh/sdk/transport-and-error) |

::: details 按操作查找 SDK 方法

| 业务需求 | 推荐入口 | 对应文档 |
| --- | --- | --- |
| 单轮非流式文本生成 | `client.ai.scenario.execute({ type: 'text-generate', ... })` | [首次 AI 调用与流式输出](/zh/sdk/first-ai-call) |
| 流式输出、取消请求与推理摘要 | `@nimiplatform/sdk/ai` 中的 `createNimiLocalAppTextModel(client.ai, { slotId })` | [首次 AI 调用与流式输出](/zh/sdk/first-ai-call) |
| JSON Schema 结构化输出与多步工具调用循环 | `createNimiLocalAppTextModel(client.ai)`（`responseFormat`、`tools`、`turnItems`） | [结构化结果与工具调用](/zh/sdk/tools-and-structured) |
| 向量嵌入、相关性重排与结构化判定 | `client.ai.scenario.execute({ type: 'text-embed' \| 'text-rerank' \| 'text-decide', ... })` | [结构化结果与工具调用](/zh/sdk/tools-and-structured) |
| 持久化 Scenario Job（全部 24 类媒体、视觉、文档、音乐与文本标注任务） | `client.ai.scenarioJobs.{submit,lookupSubmission,subscribe,get,cancel}` + `client.ai.artifacts.{uploadStream,read}` | [多模态媒体](/zh/runtime/multimodal) · [能力目录参考](/zh/reference/capabilities) |
| 双向实时与视觉会话 | `client.ai.realtime.*`、`client.ai.visualSessions.*`（桌面原生含 `client.ai.videoSessions.*`） | [流式与实时会话](/zh/runtime/streaming) |
| 自定义音色资产 | `client.ai.voiceAssets.{list,get,delete}` + `voice-create` 任务 | [音色资产全生命周期](/zh/runtime/voice-asset-lifecycle) |
| AI 槽位配置与可用选项查询 | `shell.openCenter(...)` + `client.aiConfig.{get,overwrite,listOptions,seedFromAccountDefault,deleteSlot}` | [AI 配置与槽位](/zh/sdk/ai-config-surface) |
| LocalAgent、伙伴协作任务与对话 | `client.agents`、`client.agentWork`、`client.agentConfigure`、`client.conversation`、`client.embodiment` | [伙伴与记忆](/zh/runtime/agents-and-memory) |
| 跨应用集成与活动待办跳转 | `client.integration.{listCatalog,invoke,getCall,...}`（桌面提供方：`registerProvider`、`pollProvider`、`completeProvider`、`unregisterProvider`），`client.activity.{put,list,subscribe,open,onOpenRequest}` | [集成与活动](/zh/runtime/integrations) |
| 应用私有 JSON 与二进制资产存储 | `client.storage.documents.*`、`client.storage.assets.{write,read,adoptArtifact,delete}` | [应用存储与权限](/zh/build/storage-and-access) |
| 接入 Vercel AI SDK 7 | `@nimiplatform/sdk-adapter-vercel-ai` 中的 `createNimiLocalAppVercelLanguageModel({ ai: client.ai })` | [框架适配器](/zh/sdk/adapters) |
| 访问 Realm 世界与用户角色 | `client.realm.worldCore`、`client.realm.personaCharacter` | [Realm 与世界数据](/zh/sdk/realm-world-client) |
| 结构化错误处理、离线判定与单元测试 | `./types`（`isNimiError`、`asNimiError`、`extractNimiErrorFields`、`classifyOfflineError`）；`./testing`（`createNimiMockModel`） | [传输、错误处理与测试](/zh/sdk/transport-and-error) |

:::

## 获取合适的客户端

在桌面、网页和 Android 应用中，通过 App Shell 获取用户登录并连接后的客户端。维护宿主或独立服务时，再选择对应的专用入口。

| 运行环境 | 入口方式 | 客户端类型 | 适用场景 |
| --- | --- | --- | --- |
| 桌面、网页和 Android 应用 | `@nimiplatform/app-shell` 的 `waitForNimiShell()` → `shell.scope.client` | `NimiAppRuntimeClient` | 跨端通用的应用操作。使用可选方法时，请先检查当前客户端是否提供。 |
| 桌面端原生宿主初始化 | `@nimiplatform/sdk` 的 `createNimiClient({ localApp: { standardShell } })` | `NimiLocalAppClient` | 由受管桌面端预加载壳层注入标准桥接后构造，在跨端能力子集基础上补充桌面原生专属能力（`integration` 提供方接口 `registerProvider`/`pollProvider`/`completeProvider`/`unregisterProvider`、`ai.videoSessions`、`storage.assets.reveal`、`realm.chat`、`realm.realtime`、`agentRealtime`、`lifeSpace`、`auth.status`、`currentUser.get`、`host.getLocale`）。 |
| 独立授权的 Node.js 脚本与后端服务 | `@nimiplatform/sdk/runtime` 的 `createRuntime()`、`@nimiplatform/sdk/realm` 的 `createRealm()` | `Runtime`、`Realm` | 在 App 壳层之外自行管理授权传输或 Realm 登录态的 CLI 工具、后台服务与宿主管理工具。 |

### 普通 Nimi App（`@nimiplatform/app-shell`）

这个辅助函数假设应用声明了 `main` 槽位。`waitForNimiShell()` 等待界面初始化：`scope` 为空说明用户还未登录或连接，此时应打开 `account` 页签；已连接但 `main` 槽位尚未选定时，再打开 `models` 页签。

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function getActiveClient(): Promise<NimiAppRuntimeClient> {
  const shell = await waitForNimiShell();
  if (!shell.scope) {
    shell.openCenter({ section: 'account' });
    throw new Error('请先登录并连接 Nimi Runtime。');
  }
  const slot = shell.getSlotState('main');
  if (!slot || slot.source === 'unset' ||
      !['local-configured', 'cloud-configured', 'external-configured'].includes(slot.posture)) {
    shell.openCenter({ section: 'models', slotId: 'main' });
    throw new Error('请先为 main 槽位选择模型。');
  }
  return shell.scope.client;
}
```

### 桌面端原生宿主入口（`createNimiClient`）

`@nimiplatform/sdk` 导出的 `createNimiClient` 仅接受 `{ localApp: { standardShell } }` 这一种配置形态并返回 `NimiLocalAppClient`。传入任何其他字段都会立即以 `SDK_CLIENT_CONFIG_INVALID` 报错拒绝。

独立的 `createRuntime()` 连接没有受验证的应用宿主会话。若调用 AI、配置、存储或机器管理接口时收到 `SDK_RUNTIME_METHOD_UNAVAILABLE` 或 `PROTECTED_ORIGIN_ROLE_MISMATCH`，先检查是否选错了客户端。

## 配套版本

按[安装指南](/zh/start/install)选用配套版本。普通前端可按需选择 Kit，使用 Vercel AI SDK 时另装适配器。

- `@nimiplatform/sdk` `0.26.0`
- `@nimiplatform/app-shell` `0.26.0`
- `@nimiplatform/kit` `0.26.0`
- `@nimiplatform/sdk-adapter-vercel-ai` `0.10.0`（peer 依赖 `@nimiplatform/sdk@^0.26.0`、`ai@^7.0.0`、`@ai-sdk/provider@^4.0.0`）

## SDK 模块总览

<SdkSurfaces />

## 公开导出子路径（共 17 个）

`@nimiplatform/sdk` 在 `sdks/typescript/package.json` 中声明了 17 个公开导出子路径；外部框架适配器以独立包形式发布。

| 公开子路径 | 对应源文件 | 职责说明 |
| --- | --- | --- |
| `@nimiplatform/sdk` | `index.ts` | 根入口，重导出 `createNimiClient`、App/AI/Runtime/Realm 核心工厂函数、契约工具与基础错误类型。 |
| `@nimiplatform/sdk/app` | `core/app/index.ts` | 跨端 `NimiAppRuntimeClient`、桌面端 `NimiLocalAppClient`、`NimiLocalAppStandardShell` 及各领域操作接口。 |
| `@nimiplatform/sdk/ai` | `core/ai/index.ts` | `NimiAiModel`、`createNimiLocalAppTextModel`、`createNimiRuntimeAIModel`、`collectNimiTextStream` 与 AIConfig 校验类型。 |
| `@nimiplatform/sdk/runtime` | `runtime/index.ts` | 独立 `createRuntime`、`createRuntimeElectronIpcTransport`、`createNimiRuntimeLocalEnvironmentClient` 与 Runtime 方法分组。 |
| `@nimiplatform/sdk/runtime/remote` | `runtime/remote.ts` | 远程直连 WebRTC 客户端 `connectRemoteRuntime`、`RemoteRuntimeAppConnection`、`createBrowserRuntimePeer` 与隧道辅助接口。 |
| `@nimiplatform/sdk/runtime/generated` | `runtime/generated.ts` | 生成的 Runtime protobuf DTO 类型、枚举常量、线协议编解码器与 RPC 鉴权要求。 |
| `@nimiplatform/sdk/runtime/host` | `runtime/host.ts` | 仅限宿主使用的 `createNimiHostRuntimeTypedClient`、宿主编解码器、AIConfig 请求解码器与连接器鉴权获取工具。 |
| `@nimiplatform/sdk/runtime/wire-types` | `runtime/wire-types/index.ts` | 生成的公共线协议类型与枚举集合，涵盖身份、Agent 参与、本地记忆、Reason Code 与 AI 场景契约。 |
| `@nimiplatform/sdk/realm` | `realm/index.ts` | 面向外部授权脚本与后端工具的独立 `createRealm` 客户端及 Realm HTTP 方法分组。 |
| `@nimiplatform/sdk/realm/runtime-client` | `realm/runtime-client.ts` | 正式远程来源登录（`prepareRuntimeClientLogin`、`completeRuntimeClientLogin`、`readRuntimeClientSource`）与 `RuntimeClientSession`。 |
| `@nimiplatform/sdk/realm/generated` | `realm/generated.ts` | 生成的公共 Realm DTO 模型（`RealmModel<Name>`）及强类型请求/响应别名。 |
| `@nimiplatform/sdk/types` | `types/index.ts` | `JsonValue` 基础类型、`NimiError`、`isNimiError`、`extractNimiErrorFields`、`ReasonCode`、离线判定、重试工具与 ID/ULID 生成器。 |
| `@nimiplatform/sdk/contracts` | `core/contracts/index.ts` | 平台基础类型和工具（`textPart`、`NimiMessage`、`NimiFunctionTool`、`NimiRunEvent`、`NimiUsage` 与能力清单定义）。 |
| `@nimiplatform/sdk/testing` | `core/testing/index.ts` | 无需运行真实 Runtime 的确定性测试桩（`createNimiMockModel`、`createNimiTestingHarness`、`createNimiTestingAiModel`、事件与 Schema 断言）。 |
| `@nimiplatform/sdk/features/conversation` | `features/conversation/index.ts` | 会话历史预算裁剪、窗口长度测量与流式文本累积工具。 |
| `@nimiplatform/sdk/features/generation` | `features/generation/index.ts` | 面向独立 `Runtime` 客户端的媒体生成场景构造器与任务提交辅助函数（普通 App 直接使用 `shell.scope.client.ai.scenarioJobs`）。 |
| `@nimiplatform/sdk/features/evaluation` | `features/evaluation/index.ts` | Golden Run 事件顺序校验、适配器能力对等检查以及结构化 JSON 解析与修复辅助。 |

`@nimiplatform/sdk` 仅导出上述 17 个子路径，任何已退役或未声明的子路径导入均会在解析阶段直接失败。对于 App 会话引导：普通 `web` 与 `managed-web` App 导入 `@nimiplatform/app-shell`（由宿主注入运行时）；`@nimiplatform/app-shell/runtime` 仅用于 `native` Electron 渲染进程及 `nimi-app` 之外的独立自托管站点；`mobile` Android Capacitor App 使用 `@nimiplatform/app-shell/mobile`。详见[接入 Web App](/zh/start/connect-web-app)与[接入 Android App](/zh/start/connect-android-app)。

## 公开导入边界

在编写 App 或外部集成代码时，请遵守四条边界准则：

1. **只导入已声明的公开子路径**：不要引用 `runtime/internal/**`、`kit/internal/**`、`sdks/typescript/core-generated/**` 或任何未导出的内部文件路径，内部实现随时可能重构而不经过弃用期。
2. **所有平台访问经由 Runtime 与 Realm 契约中介**：普通 App 统一通过 `shell.scope.client` 访问平台能力，不要自行拼接回环 gRPC 请求、扫描本机目录或端口，也不要绕开客户端直接请求 Realm `/api/...` 接口。
3. **不在业务代码中硬编码凭证与模型**：严禁在 App 中写入商业 API Key、用户 Token 或固定供应商/模型 ID；所有能力需求和 AI 槽位应在 `nimi.app.yaml` 中声明，并由用户在 AIConfig 中配置。
4. **区分宿主工具与第三方 App 能力**：`@nimiplatform/sdk/runtime/host`、`createNimiRuntimeLocalEnvironmentClient` 以及 Kit 的 `ModelConfigAIConfigSurface` / `AppModelConfigSurface` 仅面向受管宿主（如 Nimi Home），普通 App 无法获取其权限，App Tools 静态检查会在构建阶段直接拦截这些仅限宿主的导入。

## Source Basis

- [`.nimi/spec/sdks/client-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/client-core.authority.yaml)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)
- [`sdks/typescript/package.json`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/package.json)
- [`sdks/typescript/root-client.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/root-client.ts)
- [`sdks/typescript/core/app/portable-client.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/portable-client.ts)
- [`packages/app-shell/package.json`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/package.json)
- [`runtime/internal/grpcserver/interceptor_public_transport.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/grpcserver/interceptor_public_transport.go)

<!-- nimi-docs: {"authority":["rule.nimi.runtime.remote-access.direct-transport","rule.nimi.runtime.remote-access.asset-write-stream","rule.nimi.runtime.remote-access.connection-lifetime"],"sources":["sdks/typescript/types/index.ts","sdks/typescript/types/errors.ts","sdks/typescript/core-client/index.ts","sdks/typescript/runtime/remote.ts","sdks/typescript/runtime/remote-data-channel.ts","sdks/typescript/core/testing/index.ts","examples/sdk/06-errors.ts","examples/sdk/13-testing-with-sdk.ts"]} -->

# 处理中断并测试恢复流程

用户提交生图任务后断线，任务可能仍在运行。先用已保存的 `clientSubmissionId` 找回这次提交，再决定是否提供重新生成选项。文本流意外中断时，保留草稿，检查中断详情后再决定是否允许重试。

用 `@nimiplatform/sdk/types` 读取错误，用 `@nimiplatform/sdk/testing` 模拟失败。上线前还需要在目标平台验证真实连接和模型调用。

## 公共类型与工具（`@nimiplatform/sdk/types`）

| 导出项 | 职责说明 |
| --- | --- |
| `JsonPrimitive`、`JsonValue`、`JsonObject`、`isJsonObject`、`asJsonObject` | 严格的 JSON 值类型定义及运行时类型收窄函数。 |
| `NimiError`、`NimiErrorSource`、`NimiExecutionDiagnostic`、`NimiExecutionInterruption`、`NimiRejectionLayer` | 统一错误形态（来源为 `'realm' \| 'runtime' \| 'sdk'`），携带 `reasonCode`、`actionHint`、`traceId`、`retryable`、`interruption` 与结构化 `diagnostic` 诊断字段。 |
| `isNimiError`、`asNimiError`、`createNimiError`、`extractNimiErrorFields` | 用于从未知异常对象（含嵌套包装或 `AggregateError` 合并错误）中安全提取 Nimi 错误字段。`extractNimiErrorFields` 会省略 `details`；需要读取 `details`（如 `details.reasonMetadata.integration_reason`）时请使用 `asNimiError(error)`。 |
| `ReasonCode`、`ReasonCodeValue`、`isRetryableReasonCode` | 平台标准 Reason Code 常量集与可重试判定函数。 |
| `classifyOfflineError`、`classifyOfflineReasonCode`、`isRuntimeOfflineReasonCode`、`isRealmOfflineReasonCode`、`OfflineReasonCodeOwner` | 将 `RUNTIME_UNAVAILABLE` / `RUNTIME_BRIDGE_DAEMON_UNAVAILABLE`（`'runtime'`）与 `REALM_UNAVAILABLE`（`'realm'`）离线故障同业务/输入错误区分开来（注意：对 `SDK_RUNTIME_REMOTE_UNAVAILABLE` 返回 `null`）。 |
| `CoreMetadata`、`CoreUnaryRequest`、`CoreStreamRequest`、`CoreClientStreamRequest` | 底层传输请求描述符。 |
| `requestWithRetry`、`getRetryDelayMs`、`RetryOptions`、`RetryEvent`、`RetryReasonKind` | 可配置退避重试器与重试过程观测回调。 |
| `createNimiClientId`、`createNimiUlid` | 客户端唯一标识生成器（例如为异步 Scenario Job 生成 `clientSubmissionId`）。 |

### 保持各类标识符的语义归属

虽然许多平台 ID 在运行时都是字符串，但它们**绝不能互相替代**：

- Realm 的角色 ID 不是 LocalAgent 的 `agentHandle`。调用 Agent 会话或配置操作时，必须使用 `client.agents.listReferences()` 返回的当前会话作用域 `agentHandle`，不要手工拼接或强转裸本地 Agent ID。
- `client.ai.artifacts.uploadStream` 或已完成 Scenario Job 返回的 `artifactId` 仅对当前会话有效，不代表跨 App 永久可读；需要长期留存的文件应通过 `client.storage.assets.adoptArtifact` 写入 App 私有存储。

## 结构化错误检查与恢复分流

用结构化错误码选择恢复动作，避免按错误文本中的关键词判断。在 `catch` 块中先用 `isNimiError` 或 `extractNimiErrorFields` 提取结构化字段；需要检查 `details`（例如集成子原因）时使用 `asNimiError(error)`：

<<< ../../../examples/sdk/06-errors.ts#inspect

推荐按以下优先级决定恢复动作：

1. **`interruption.resubmitDisposition === 'outcome-uncertain'`**：**严禁自动重提**。请求可能在断线前已被上游执行或计费，必须先查询原始异步 Job（`lookupSubmission` / `get`）或权威状态，再由用户决定后续动作。
2. **`interruption.resubmitDisposition === 'caller-may-resubmit'`**：可以安全重试（例如 Runtime 在真正落盘提交前重启）。
3. **离线与远程断连判定**：`classifyOfflineError(error)` 对 `RUNTIME_UNAVAILABLE`（及 `RUNTIME_BRIDGE_DAEMON_UNAVAILABLE`）返回 `'runtime'`，对 `REALM_UNAVAILABLE` 返回 `'realm'`，但对远程数据通道构造的 **`SDK_RUNTIME_REMOTE_UNAVAILABLE` 返回 `null`**（见 `sdks/typescript/runtime/remote-data-channel.ts`）。因此处理远程 WebRTC 断连时，必须结合 **`shell.snapshot.runtime.status`**（`'disconnected'` / `'recovering'` / `'unavailable'`）以及准确的 **`reasonCode`** 字符串（`'SDK_RUNTIME_REMOTE_UNAVAILABLE'` / `'RUNTIME_UNAVAILABLE'`）共同判断。
4. **错误码业务分类**：v2 本地会话、远程通道与槽位配置错误码未挂载在 `ReasonCode` 枚举上，应按字符串字面量匹配：`'LOCAL_APP_SESSION_REVOKED'`、`'LOCAL_APP_ACCESS_DENIED'`、`'LOCAL_APP_OPERATION_UNAVAILABLE'`、`'AI_CONFIG_NOT_FOUND'` 与 `'SDK_RUNTIME_REMOTE_UNAVAILABLE'`。其中集成操作缺少用户授权时，Runtime 返回 `'LOCAL_APP_OPERATION_UNAVAILABLE'`，并将 `'INTEGRATION_PERMISSION_REQUIRED'` 放在 `asNimiError(error).details?.reasonMetadata?.integration_reason`（桌面端）。远程直连未提供该元数据时，检查 `error.message` 是否与该标识完全相同。相同错误码也可能源于缺少 `app_access` 权限域、输入无效或操作不可用。其余标准 Runtime 错误码（如 `ReasonCode.AI_LOADOUT_NOT_CONFIGURED`、`ReasonCode.AI_MODEL_NOT_READY`、`ReasonCode.AI_CONNECTOR_CREDENTIAL_MISSING`、`ReasonCode.AI_PROVIDER_RATE_LIMITED`、`ReasonCode.AI_INPUT_INVALID`）可直接通过 `ReasonCode` 匹配。

结合 `error.diagnostic?.layer` 还可进一步定位拦截发生在哪一层：`'config_or_routing'`、`'custody_or_input'`、`'dialect_surface'`、`'upstream_or_engine'`、`'wire_decode'` 或 `'transport'`。

<<< ../../../examples/sdk/06-errors.ts#classify

## 传输语义与持久化任务恢复

桌面端原生 App 走宿主的受保护通道；网页端与 Android 远程 App 则通过 **Pion WebRTC v4 数据通道**直连用户的主桌面端 Runtime。

### 连接生命周期与直连网络

远程 WebRTC 连接使用纯 STUN 收集候选（无 TURN 中继），并在瞬时 `'disconnected'` 时保持默认 15 秒宽限期（可通过 `connectRemoteRuntime` 的 `disconnectGraceMs` 覆盖）；进入 `'failed'` / `'closed'`、DataChannel 关闭、来源被撤销、主 Runtime 解绑或账号切换时会立即断开并终止在途请求。切回前台后，`@nimiplatform/app-shell` 会重新建立新连接，但不会续传已中断的流或重放丢失上传；完整连接生命周期规则见[账号与会话认证](/zh/runtime/account-and-session)。

### 媒体上传与有界信用流控（Bounded Credits）

- **媒体输入引用**：优先传入内联字节或 App 已授权的 Artifact / 资源引用。主 PC Runtime 绝不会在本地或外部路由中代客户端抓取 URL；仅受支持的纯云端直通方言接受经语法校验的 `httpsUrl`（规则详见[多模态媒体](/zh/runtime/multimodal)）。
- **有界信用写入**：资源写入流（`client.storage.assets.write` 与 `client.ai.artifacts.uploadStream`）按 Runtime 签发的流控信用分块发送。中途断线、取消或来源失效时写流直接报错，既不会提交半成品文件也不会断点续传，恢复连接后重新上传即可。

### 使用 `clientSubmissionId` 恢复不确定提交

调用 `client.ai.scenarioJobs.submit(...)` 前先用 `createNimiClientId('job')` 生成并持久化 `clientSubmissionId`，遇到断线或结果不确定时用 `lookupSubmission(clientSubmissionId)` 与 `get(jobId)` 核对原任务，用户显式停止时调用 `cancel(jobId, reason)`——完整恢复协议见[流式与异步任务](/zh/runtime/streaming)、[`examples/sdk/05-scenario-job.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/05-scenario-job.ts) 与[故障排查](/zh/start/troubleshooting)。

## 确定性单元测试（`@nimiplatform/sdk/testing`）

借助 `@nimiplatform/sdk/testing`，无需启动本地 Runtime 守护进程即可测试流式解析、多步工具循环、结构化输出校验与宿主失败分流。

### 轻量 Mock 模型（`createNimiMockModel`）

使用 `createNimiMockModel`、`collectMockModelStream`、`createNimiToolCall`、`assertNimiEventOrder`、`assertNimiOutputSchema` 与 `userTextMessage` 快速验证事件顺序和工具调用回合：

<<< ../../../examples/sdk/13-testing-with-sdk.ts#mock-model

### 宿主故障与取消测试（`createNimiTestingHarness`）

需要测试宿主不可用（`host-unavailable`）、不支持的方法（`unsupported`）或固定追踪种子时，搭配使用 `createNimiTestingHarness` 与 `createNimiTestingAiModel`：

<<< ../../../examples/sdk/13-testing-with-sdk.ts#testing-harness

## Source Basis

- [`.nimi/spec/sdks/client-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/client-core.authority.yaml)
- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`sdks/typescript/types/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/types/index.ts)
- [`sdks/typescript/types/errors.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/types/errors.ts)
- [`sdks/typescript/core-client/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core-client/index.ts)
- [`sdks/typescript/runtime/remote.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote.ts)
- [`sdks/typescript/runtime/remote-data-channel.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote-data-channel.ts)
- [`sdks/typescript/core/testing/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/testing/index.ts)
- [`packages/app-shell/src/core/app-session.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/app-session.ts)
- [`examples/sdk/06-errors.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/06-errors.ts)
- [`examples/sdk/13-testing-with-sdk.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/13-testing-with-sdk.ts)

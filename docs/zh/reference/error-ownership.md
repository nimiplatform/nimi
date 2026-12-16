<!-- nimi-docs: {"authority":["definition.nimi.runtime.rpc-foundations.error-plane","definition.nimi.sdks.client-core.error-projection-plane","rule.nimi.sdks.client-core.r021"],"sources":["sdks/typescript/types/errors.ts","proto/runtime/v1/common.proto","config/sdks-error-codes.yaml"]} -->

# 根据 SDK 错误决定下一步

先看 `NimiError.reasonCode` 和 `actionHint`。缺少模型配置时，请用户打开 Nimi Center。提交任务后没有收到回执时，用原来的 `clientSubmissionId` 查询状态。保留 `traceId` 便于排查，同时保留用户草稿。

处理[传输中断与恢复测试](/zh/sdk/transport-and-error)时，先查看中断详情，再决定是否允许重试。

## `NimiError` 字段结构

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `reasonCode` | `string` | 机器可读的主错误码（如 `AI_MODEL_NOT_READY`、`LOCAL_APP_SESSION_REVOKED`、`AI_PROVIDER_RATE_LIMITED`）。 |
| `code` | `string` | 与 `reasonCode` 或传输错误标识对齐的错误码。 |
| `source` | `'realm' \| 'runtime' \| 'sdk'` | 标识产生故障的层级。 |
| `actionHint` | `string` | 推荐处置提示（如 `check_runtime_logs`、`retry_or_check_runtime_status`）。 |
| `traceId` | `string` | 串联客户端错误与 Runtime 审计日志的追踪 ID（离线生成的错误带 `offline_*` 前缀）。 |
| `retryable` | `boolean` | 是否允许安全重试；当 `interruption.resubmitDisposition === 'outcome-uncertain'` 时强制为 `false`。 |
| `interruption` | `{ cause, resubmitDisposition }` | 执行中途被打断时出现（如 `cause: 'runtime-restart'`，区分 `caller-may-resubmit` 与 `outcome-uncertain`）。 |
| `diagnostic` | `NimiExecutionDiagnostic` | 可选的 7 字段执行诊断：`layer`、`dialect`、`field`、`upstreamStatus?`、`upstreamCode`、`upstreamMessage`、`retryable`。 |

其中 `diagnostic.layer` 把 AI 执行失败精确定位到 6 个封闭分层：`config_or_routing`、`custody_or_input`、`dialect_surface`、`upstream_or_engine`、`wire_decode` 和 `transport`。

## 常用 `reasonCode` 族

### Runtime 错误码（`proto/runtime/v1/common.proto`）

| 家族 / 前缀 | 代表错误码 | 常见原因与处置 |
| --- | --- | --- |
| **本地应用会话与访问（`LOCAL_APP_*`）** | `LOCAL_APP_SESSION_REVOKED`、`LOCAL_APP_ACCESS_DENIED`、`LOCAL_APP_OPERATION_UNAVAILABLE`、`LOCAL_APP_OWNER_UNAVAILABLE` | v2 应用会话与权限主错误族：会话过期或被撤销、Tier-2 远程来源尚未在 PC Home 确认、`nimi.app.yaml` 缺少对应 `app_access` 声明，或集成操作缺少用户授权（以 `LOCAL_APP_OPERATION_UNAVAILABLE` 返回，并在 `asNimiError(error).details?.reasonMetadata?.integration_reason` 或 `error.message` 中携带 `'INTEGRATION_PERMISSION_REQUIRED'`）。通过 `@nimiplatform/app-shell` 重建会话、补齐清单域，或引导用户前往 **Nimi Home → 集成** 授权。 |
| **会话与信封** | `SESSION_EXPIRED`、`PRINCIPAL_UNAUTHORIZED`、`APP_NOT_REGISTERED`、`PROTOCOL_ENVELOPE_INVALID` | 受保护 App 会话过期、账号切换或请求信封无效。通过 `@nimiplatform/app-shell` 重新建立会话并刷新句柄。 |
| **特定范围应用授权（`APP_*`）** | `APP_AUTHORIZATION_DENIED`、`APP_CONSENT_MISSING`、`APP_RESOURCE_OUT_OF_SCOPE`、`APP_TOKEN_REVOKED` | 传统或特定权限检查（例如费用可见性等授权闸门）拒绝访问。请核对应用声明的范围，或在 PC Home 中引导用户重新确认授权。 |
| **认证（`AUTH_*`）** | `AUTH_TOKEN_INVALID`、`AUTH_TOKEN_EXPIRED`、`AUTH_REVOCATION_UNAVAILABLE` | Realm JWT 校验或吊销检查失败；提示用户在 Nimi Home 重新联机登录。 |
| **AI 配置、Loadout 与路由（`AI_CONFIG_*`、`AI_LOADOUT_*`、`AI_MODEL_*`、`AI_ROUTE_*`、`AI_CONNECTOR_*`、`EXTERNAL_EXECUTOR_*`）** | `AI_CONFIG_NOT_FOUND`、`AI_LOADOUT_NOT_CONFIGURED`、`AI_LOADOUT_DRIVER_UNAVAILABLE`、`AI_MODEL_NOT_FOUND`、`AI_MODEL_NOT_READY`、`AI_ROUTE_UNSUPPORTED`、`AI_ROUTE_FALLBACK_DENIED`、`AI_CONNECTOR_DISABLED`、`AI_CONNECTOR_CREDENTIAL_MISSING`、`EXTERNAL_EXECUTOR_NOT_FOUND`、`EXTERNAL_EXECUTOR_DISABLED`、`EXTERNAL_EXECUTOR_CREDENTIAL_MISSING` | 槽位未配置、本地权重或 Loadout 驱动未就绪、路由违反 `local_only`，或云端 Connector / 外部执行器未启用。调用 `shell.openCenter({ section: 'models', slotId })` 引导配置。 |
| **本地模型与推理执行（`AI_LOCAL_*`、`AI_LOCAL_EXECUTION_*`）** | `AI_LOCAL_MODEL_UNAVAILABLE`、`AI_LOCAL_SERVICE_UNAVAILABLE`、`AI_LOCAL_DOWNLOAD_HASH_MISMATCH`、`AI_LOCAL_COMPONENT_INCOMPATIBLE`、`AI_LOCAL_EXECUTION_LOAD_FAILED`、`AI_LOCAL_EXECUTION_INFERENCE_FAILED`、`AI_LOCAL_EXECUTION_OUT_OF_MEMORY`、`AI_LOCAL_EXECUTION_PROCESS_CRASHED` | 本地引擎未运行、内存/显存不足、模型加载失败、缺少配套资产槽位或哈希校验不通过；引导用户在 Nimi Home -> **AI 能力** 中修复或重导。 |
| **服务商与执行（`AI_PROVIDER_*`、`AI_CONTENT_FILTER_BLOCKED`、`AI_EXECUTION_INTERRUPTED`）** | `AI_PROVIDER_UNAVAILABLE`、`AI_PROVIDER_AUTH_FAILED`、`AI_PROVIDER_RATE_LIMITED`、`AI_PROVIDER_TIMEOUT`、`AI_PROVIDER_INTERNAL`、`AI_CONTENT_FILTER_BLOCKED`、`AI_EXECUTION_INTERRUPTED`、`AI_INPUT_LIMIT_EXCEEDED` | 出站内容检查拦截敏感密钥、上游限流或超时、或 Runtime 中途重启。先核对 `retryable`、`diagnostic` 与 `interruption.resubmitDisposition`。 |
| **多模态与任务（`AI_MEDIA_*`）** | `AI_MEDIA_SPEC_INVALID`、`AI_MEDIA_OPTION_UNSUPPORTED`、`AI_MEDIA_JOB_NOT_FOUND`、`AI_MEDIA_JOB_NOT_CANCELLABLE`、`AI_MEDIA_IDEMPOTENCY_CONFLICT` | 多模态 `inputs[]` 或参数非法、任务 ID 不存在或 `clientSubmissionId` 冲突；请校验输入并通过 `lookupSubmission` 查询任务。 |

### SDK 错误码（`config/sdks-error-codes.yaml`）

- **`SDK_CONFIG` / `SDK_CORE`**（`SDK_APP_ID_REQUIRED`、`SDK_TRANSPORT_INVALID`、`SDK_CORE_TRANSPORT_REQUIRED`）：客户端初始化参数错误，应修复调用方代码，切勿盲目重试。
- **`SDK_HOST`**（`SDK_HOST_UNAVAILABLE`、`SDK_HOST_CAPABILITY_DENIED`、`SDK_INVALID_INPUT`）：宿主桥接不可用或参数被宿主拒绝。
- **`SDK_RUNTIME` / `SDK_AI`**（`SDK_RUNTIME_REMOTE_UNAVAILABLE`、`SDK_RUNTIME_NODE_GRPC_STREAM_BACKPRESSURE`、`SDK_AI_CONFIG_INVALID`、`SDK_AI_RUNTIME_OUTPUT_INVALID`）：远程 WebRTC 数据通道断连（注意 `classifyOfflineError` 对 `SDK_RUNTIME_REMOTE_UNAVAILABLE` 返回 `null`，需结合 `shell.snapshot.runtime.status` 显式按字符串匹配）、传输背压、槽位配置非法或 Runtime 返回体不符合契约。

## 在 App 中处理 `NimiError`

```ts
import type { NimiShellElement } from '@nimiplatform/app-shell';
import { asNimiError, isNimiError } from '@nimiplatform/sdk/types';

export async function runWithErrorHandling(
  shell: NimiShellElement,
  operation: () => Promise<void>,
): Promise<void> {
  try {
    // 例如调用 client.ai.text.streamTurn(...) 或 client.ai.scenarioJobs.submit(...)
    await operation();
  } catch (cause) {
    const err = asNimiError(cause);
    if (err.reasonCode === 'AI_MODEL_NOT_READY' || err.reasonCode === 'AI_MODEL_NOT_FOUND') {
      shell.openCenter({ section: 'models', slotId: 'main' });
      return;
    }
    if (err.interruption?.resubmitDisposition === 'outcome-uncertain') {
      // 存在不确定副作用时，先查询既有任务状态而非盲目重发。
      console.warn('Check job status before retrying', err.traceId);
      return;
    }
    if (err.retryable) {
      // 幂等操作可按退避策略重试。
    }
    if (isNimiError(err) && err.diagnostic) {
      console.error(err.diagnostic.layer, err.diagnostic.upstreamCode, err.traceId);
    }
  }
}
```

## 分层归属与重试原则

| 层级 | 负责范围 | 重试策略 |
| --- | --- | --- |
| **Realm** | 账号认证、社交图谱、世界写操作（`baseContentHash` 冲突） | `replace` 冲突时先重新读取最新版本；认证类错误不可静默重试。 |
| **Runtime** | 模型推理、Connector、Loadout、异步任务、内容检查、会话与权限校验 | 仅在 `retryable: true` 且操作幂等时重试；`outcome-uncertain` 或异步任务须先调用 `lookupSubmission` / `get`。 |
| **SDK** | 参数校验、传输封包与 `NimiError` 归一化 | 参数校验失败一律不重试（`retryable: false`）；离线错误附带 `offline_*` 追踪 ID。 |
| **App / Home UI** | 场景化提示、打开 Nimi Center、流中断时清理半截输出 | 停止或断连时丢弃未完成片段，保留已提交的历史记录。 |

## Source Basis

- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`.nimi/spec/sdks/client-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/client-core.authority.yaml)
- [`sdks/typescript/types/errors.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/types/errors.ts)
- [`proto/runtime/v1/common.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/common.proto)
- [`config/sdks-error-codes.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/sdks-error-codes.yaml)

# 查看本机健康状态与 AI 活动

一次请求迟迟没有结果时，先在桌面端 Home 查看 Runtime 健康状态和正在运行的 AI 任务。排查过去的请求时，可以对照时间查看用量与云端调用历史。要确认结果是否已经保存，还需回到发起任务的应用。

这些只读诊断来自 `RuntimeAuditService`（`proto/runtime/v1/audit.proto`）。桌面端 Home 的诊断视图不包含提示词、模型输出、端点地址或凭据。

## 请求失败排查流程

当 App 调用异常失败时，建议按以下四步定位根因：

1. **提取 SDK 结构化错误字段：** 从捕获的 `NimiError`（或流式 `failed` 事件）中取出 `reasonCode`、`actionHint`、`traceId` 与 `retryable`：

```ts
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';

export async function traceOperation<T>(runAppOperation: () => Promise<T>): Promise<T> {
  try {
    return await runAppOperation();
  } catch (error) {
    const { reasonCode, actionHint, traceId, retryable } = extractNimiErrorFields(error);
    console.error({ reasonCode, actionHint, traceId, retryable });
    throw error;
  }
}
```

2. **核查本机环境与服务健康状态：**
   - **已安装 Nimi Home（全平台）：** 直接在桌面端 Home 查看 Runtime 状态、在途 AI 任务与诊断信息；**Windows 固定服务安装版**还可在终端运行 `nimi status` 或 `nimi doctor`（macOS 由桌面端 Home 直接托管 Runtime）。
   - **主仓库贡献者（`nimi` 工作区）：** 可运行 `pnpm runtime:cmd -- doctor` 与 `pnpm runtime:health`，或直接查看运行 `pnpm dev:runtime` 的终端日志（`nimi logs` 不暴露受保护服务日志）。
3. **凭 `traceId` 与时间窗口查询受保护审计和云端历史：**
   - 在桌面端 Home 诊断面板（或通过受保护宿主接口）调用 `ListDesktopAuditEvents`，传入 `trace_id`（或 `request_id`）及不超过 7 天的 UTC 时间窗口，即可确认请求在哪个域（`ai`、`auth`、`integration`、`app`、`remote_access`）、哪项操作和哪个 `ReasonCode` 被拦截。
   - 若为云端推理失败，在同一时间窗内查询 `ListDesktopAICloudHistory`，确认请求是已抵达上游厂商后失败（核对 `outcome`、`reason_code` 与 `usage_measured`），还是在配置或输入托管阶段提前拦截（`RejectionLayer`）。
4. **排查并发与资源调度压力：** 检查 `GetRuntimeHealth`（`status`、`queue_depth`、`active_inference_jobs`、`memory_bytes`、`vram_bytes`）与 `GetDesktopAIActivitySnapshot`，排除并发槽位打满或磁盘/内存调度阈值拒绝（`diskDenialThresholdBytes`、`preemptionOccupancyPercent`）。

## 审计落盘位置与完整性原则

- **存储边界分离：** 持久化 Runtime 审计行存放在 `<dataRoot>/core`（源码开发模式为 `<dataRoot>/dev/<realm>`）的状态库中；操作系统级受保护安全账本保存在服务自持的受保护根目录（例如 Windows 上的 `%ProgramData%\Nimi\Runtime\Protected`）；`<dataRoot>/audit` 存放本地审计导出视图，而非受保护安全账本本身。
- **不伪造账单与零值估算：** `DesktopAICostEstimate`（`estimated_amount`、`pricing_basis`）仅为本地参考估算，绝不代表厂商实际账单。若上游厂商未上报用量或在途任务尚未回传，Runtime 会如实返回 `usage_measured: false`、`pending_usage_count` 与 `partial_reasons`，不会用 0 冒充已计量。
- **外部执行器遥测边界：** 桌面端 AI 活动快照与云端历史记录覆盖 Runtime 托管的 `LOCAL` Loadout 与 `CLOUD` Connector；用户自行运行的外部执行器（如 Ollama、ComfyUI）由各自服务保留日志与指标，不计入云端调用历史。
- **全链路关联键：** 每次请求都会生成标准 `trace_id`（并在审计记录中与 `request_id` 对齐）。

## 宿主与贡献者参考：`RuntimeAuditService`（共 9 个 RPC）

| RPC | 流式 | 调用面 | 返回内容与边界 |
| --- | :---: | --- | --- |
| `GetRuntimeHealth` | 一元 | 运维 / Home | 返回 `RuntimeHealthStatus`（`STOPPED`、`STARTING`、`READY`、`DEGRADED`、`STOPPING`）、`queue_depth`、`active_inference_jobs`、CPU/内存/显存采样与 `sampled_at`。 |
| `SubscribeRuntimeHealthEvents` | 服务端流 | 运维 / Home | 守护进程健康状态或负载变化时推送带递增序号的 `RuntimeHealthEvent`。 |
| `GetDesktopAIActivitySnapshot` | 一元 | 受保护桌面端 Home | 返回当前在途 `DesktopAIExecution` 列表（`route` 为 `LOCAL`/`CLOUD`，`state` 为 `RUNNING`/`OBSERVATION_UNKNOWN`，含能力、模型与来源）以及完整性标记（`records_complete`、`partial_reasons`）。 |
| `SubscribeDesktopAIActivity` | 服务端流 | 受保护桌面端 Home | 随 AI 执行开始或结束持续推送最新版本的 `DesktopAIActivitySnapshot`。 |
| `GetDesktopAIUsageSummary` | 一元 | 受保护桌面端 Home | 按半开 UTC 时间窗（最长 **7 天**，可按 `connector_ref` 过滤）汇总 `DesktopAIUsageTotals`（`attempt_count`、`measured_attempt_count`、`pending_usage_count`、`input_tokens`、`output_tokens`、`cached_input_tokens`、`reasoning_output_tokens`、`compute_ms`、`unpriced_attempt_count`）、分组统计、估算费用及完整度标记（`source_complete`、`time_complete`、`quantity_complete`、`attribution_complete`）。 |
| `ListDesktopAICloudHistory` | 一元 | 受保护桌面端 Home | 分页查询云端调用记录 `DesktopAICloudAttempt`（按 `connector_ref` 与时间窗筛选），包含 `outcome`（`RUNNING`、`SUCCEEDED`、`FAILED`、`CANCELLED`、`UNKNOWN`）、`reason_code`、`usage_measured` 与按模型拆分的 `UsageStats`；不携带任何提示词、输出、端点或凭据。 |
| `ListDesktopAuditEvents` | 一元 | 受保护桌面端 Home | 协议层白名单裁剪的 `DesktopAuditEventProjection`（仅含 `audit_id`、`request_id`、`app_id`、`domain`、`operation`、`reason_code`、`trace_id`、`timestamp`、`caller_kind`），要求提供不超过 **7 天** 的时间窗口；敏感的 `payload`、`subject_user_id`、`token_id` 与 `principal_id` 在协议消息中根本不存在。 |
| `ListAuditEvents` | 一元 | 特权 / 内部运维 | 返回完整 `AuditEventRecord`，支持按 `app_id`、`subject_user_id`、`domain`、`reason_code`、`caller_kind` 与时间范围检索。 |
| `ExportAuditEvents` | 服务端流 | 特权 / 内部运维 | 按时间范围流式导出 `AuditExportChunk`（含 `export_id`、`sequence`、`chunk`、`eof`、`mime_type` 与可选压缩）。流中断时只产出部分数据，需针对目标时间窗重新发起导出。 |

受保护桌面端接口（`GetDesktopAIActivitySnapshot`、`GetDesktopAIUsageSummary`、`ListDesktopAICloudHistory`、`ListDesktopAuditEvents`）始终由本机受保护载体自动推导当前已登录账号，请求结构中特意不提供调用方账号选择字段。

## 相关文档

- [CLI、启动方式与配置契约](/zh/runtime/cli-and-config)
- [传输、重试与错误处理](/zh/sdk/transport-and-error)
- [错误归属参考](/zh/reference/error-ownership)
- [故障排查](/zh/start/troubleshooting)

## Source Basis

- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`proto/runtime/v1/audit.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/audit.proto)
- [`runtime/internal/config/types.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/types.go)
- [`runtime/internal/config/data_plane.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/data_plane.go)

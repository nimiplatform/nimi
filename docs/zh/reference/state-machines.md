<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a"],"sources":["proto/runtime/v1/common.proto","proto/runtime/v1/audit.proto","proto/runtime/v1/ai.proto"]} -->

# 查看 Runtime 健康状态与任务进度

Runtime 处于 `READY` 时可以接收请求，具体模型仍可能需要准备。任务提交后有独立的状态。如果用户点了停止，请根据任务最终状态和 `stopOutcome` 告知实际结果。

## 1. Runtime 守护进程健康生命周期

由 `proto/runtime/v1/audit.proto` 中的 `RuntimeHealthStatus` 定义：

```text
STARTING ──> READY <──> DEGRADED
   │           │           │
   └───────────┴───────────┴──> STOPPING ──> STOPPED
```

| 状态 | 含义 | 允许的操作 |
| --- | --- | --- |
| `STARTING` | 进程启动中，正在加载配置、初始化本地存储与模型目录 | 仅内部初始化，调用方等待服务就绪 |
| `READY` | 守护进程运行正常并对外提供受保护 RPC | 正常受理请求；单个 AI 槽位是否可用仍取决于本地模型就绪度或 Connector 配置 |
| `DEGRADED` | 核心守护进程存活，但部分子系统或自检报告降级 | 诊断查询以及未受影响的子系统可继续使用 |
| `STOPPING` | 正在优雅停机，排空活跃流并刷盘 | 拒绝新请求，在停机超时窗口内完成收尾 |
| `STOPPED` | 守护进程已完成停机或未运行 | 不对外提供 RPC 服务；派发请求前需先启动 Runtime |

## 2. 异步 `ScenarioJob` 状态机

长耗时 AI 任务（图像/视频/音乐生成、音色创建、语音合成与转写、超分、OCR 与结构化批处理）均通过 `client.ai.scenarioJobs` 以持久化 `ScenarioJob` 形式运行：

```text
SUBMITTED ──> QUEUED ──> RUNNING ──> COMPLETED（终态）
    │            │          │
    │            │          ├──> FAILED  （终态）
    │            │          ├──> TIMEOUT （终态）
    └────────────┴──────────┴──> CANCELED（终态，需检查 stopOutcome）
```

| 状态 | 是否终态 | 含义 |
| --- | :---: | --- |
| `SUBMITTED` | 否 | 请求校验通过并按 `clientSubmissionId` 落盘，等待进入调度队列 |
| `QUEUED` | 否 | 已进入工作队列，等待本地 GPU/CPU 或云端并发配额 |
| `RUNNING` | 否 | 正在执行本地推理或轮询云端任务 |
| `COMPLETED` | **是** | 执行成功，输出资产已落定，可通过 `client.ai.artifacts.read` 读取，或通过 `client.storage.assets.adoptArtifact` 持久化到应用私有存储 |
| `FAILED` | **是** | 执行失败，附带结构化 `reasonCode` 与诊断信息 |
| `TIMEOUT` | **是** | 超出服务商或 Runtime 允许的最大执行时限 |
| `CANCELED` | **是** | 已通过 `client.ai.scenarioJobs.cancel` 请求终止，需结合 `stopOutcome` 确认底层停止状态 |

### `submissionOutcome` 与 `stopOutcome`

- **`submissionOutcome`**（`'not-dispatched' | 'unknown' | 'accepted' | 'rejected'`）：反映任务派发是尚未发出（`not-dispatched`）、处于不确定交接状态（`unknown`）、已确认落盘（`accepted`），还是被明确拒绝（`rejected`）。当客户端在提交途中断连或观察到 `unknown` 时，应使用原始 `clientSubmissionId` 调用 `client.ai.scenarioJobs.lookupSubmission` 查询，而不要盲目重提导致重复扣费或重复生成。
- **`stopOutcome`**（`'not-dispatched' | 'confirmed' | 'unconfirmed'`，用于 `CANCELED` 或取消操作）：区分取消请求尚未发出（`not-dispatched`）、底层引擎或云端已确认停止执行（`confirmed`），还是上游停止状态尚未确认（`unconfirmed`）。`COMPLETED`、`FAILED` 与 `TIMEOUT` 不填充该字段。

## 其他相关生命周期

- **Avatar 就绪诊断（`CompositionState`）**：参见 [Nimi Avatar 总览](/zh/avatar/#实例启动与-compositionstate-生命周期)。
- **Realm 世界创作与并发控制（`WorldCore` + `baseContentHash`）**：参见 [Realm 与世界](/zh/platform/worlds-and-realm#世界与角色创作生命周期)。

## Source Basis

- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`proto/runtime/v1/common.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/common.proto)
- [`proto/runtime/v1/audit.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/audit.proto)
- [`proto/runtime/v1/ai.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/ai.proto)

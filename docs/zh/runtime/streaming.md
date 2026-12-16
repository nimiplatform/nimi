# 流式输出、Scenario Job 与实时会话

聊天回复适合边生成边显示。用户希望关闭应用后还能找回的图片，适合用持久化异步任务（Scenario Job）生成，并保存任务标识。实时语音交流需要建立双向会话，在用户离开时关闭。

先想清楚断线后用户期望看到什么，再选择 API 和应用需要保存的信息。

## 执行模式与协议映射

受保护 App 通过 `@nimiplatform/sdk` 调用 `LocalApp` 作用域 RPC；受信任宿主与内部调用方使用 `RuntimeAiService`、`RuntimeAiRealtimeService`、`RuntimeAiVisualSessionService` 与 `RuntimeAiVideoSessionService` 上对应的直连方法。

| 任务模式 | 受保护 App RPC / 服务 | SDK 接口 | 恢复与终态语义 |
| --- | --- | --- | --- |
| **交互式文本流** | `RuntimeAiService.StreamLocalAppTextTurn` | `client.ai.text.streamTurn` | 有序输出文本、思考摘要与工具调用增量，以显式终态事件（`completed` 或 `failed`）收尾；断连绝不会伪造成功终态。 |
| **同步 Scenario** | `RuntimeAiService.ExecuteLocalAppScenario` | `client.ai.scenario.execute` | 单次请求/响应，覆盖 4 类同步场景：`text-generate`、`text-embed`（附带不透明向量空间 `spaceId`）、`text-rerank` 与 `text-decide`。 |
| **持久化 Scenario Job** | `SubmitLocalAppScenarioJob`、`GetLocalAppScenarioJob`、`SubscribeLocalAppScenarioJobEvents`、`CancelLocalAppScenarioJob` | `client.ai.scenarioJobs.{submit,get,lookupSubmission,subscribe,cancel}` | 任务状态在 Runtime 持久化，不因 App 关闭或断网而丢失；通过 `clientSubmissionId` + `lookupSubmission` 恢复不确定的提交，以 `get(jobId)` 为终态权威结果。 |
| **双向实时会话** | `RuntimeAiRealtimeService`（`OpenRealtimeSession`、`AppendRealtimeInput`、`SubmitRealtimeOwnerControl`、`ReadRealtimeEvents`、`InterruptRealtimeOutput`、`CloseRealtimeSession`） | `client.ai.realtime.*` | 低延迟文本/PCM 音频交互会话，严格绑定 `(realtimeSessionId, generation)` 与当前在线对端会话。 |
| **连续视觉会话** | `RuntimeAiVisualSessionService`（`OpenVisualSession`、`AppendVisualSessionInput`、`InterruptVisualSession`、`CloseVisualSession`、`ReadVisualSessionEvents`） | `client.ai.visualSessions.{open,append,interrupt,waitForEnd,close}` | 有状态多帧视觉会话，支持显式打断与结束等待。 |
| **实时视频帧会话** | `RuntimeAiVideoSessionService`（`OpenVideoSession`、`SubmitVideoSessionFrame`、`ReadVideoSessionResult`、`CloseVideoSession`） | `client.ai.videoSessions.{open,submitFrame,read,close}` | 面向本地桌面载体的逐帧处理管线（便携远程网页端/Android 客户端不开放）。 |

## 持久化 Scenario Job 生命周期

图像/视频生成、超分放大、语音合成与转写、音色创建、音乐生成及 `text-annotate` 等重型任务统一以异步 Scenario Job 执行：

```text
  App 先持久化保存 clientSubmissionId
        |
        v
  scenarioJobs.submit(spec, { clientSubmissionId })
        |
        +--> [响应丢失?] ---> scenarioJobs.lookupSubmission(clientSubmissionId)
        |
        v
  返回 jobId（queued / running）
        |
        +--> 可选：scenarioJobs.subscribe(jobId)  （仅作界面实时进度提示）
        +--> 权威：scenarioJobs.get(jobId)        （确认最终状态与产物）
        |
        +--> 用户主动取消：scenarioJobs.cancel(jobId, reason)
        |
        v
  终态：completed | failed | canceled | timeout
```

### 1. 提交前先落盘 `clientSubmissionId`

调用 `submit` 之前，先生成并保存唯一的 `clientSubmissionId`。如果提交途中进程崩溃或网络中断，可以凭借该 ID 找回原始任务，避免重复提交造成多次计费或重复推理。

<<< ../../../examples/sdk/05-scenario-job.ts#submit

### 2. 恢复结果不确定的提交

<<< ../../../examples/sdk/05-scenario-job.ts#recover

### 3. 监听进度并确认权威终态

`subscribe` 推送的事件仅用于界面实时进度展示，不能把流断开当作成功或失败结论；最终状态必须由 `client.ai.scenarioJobs.get(jobId)` 确认。同时要区分 `response.observationIssue`（观测链路暂时异常）与真正的任务失败（`job.status === 'failed'`）。

<<< ../../../examples/sdk/05-scenario-job.ts#observe

### 4. 显式取消任务与停止观测的区别

触发 `AbortSignal` 或取消事件订阅只会**停止观测**，不会终止 Runtime 后台正在运行的推理。要停止任务本身，必须显式调用 `cancel` 并检查返回的任务状态（以及存在时的 `stopOutcome`），确认执行是否已真正中止。

<<< ../../../examples/sdk/05-scenario-job.ts#cancel

## 双向实时会话（`RuntimeAiRealtimeService`）

`RuntimeAiRealtimeService` 在本地桌面端和已准入的远程网页端/Android 端均支持有状态 `realtime.interact` 文本与 PCM 音频交互：

- **会话与连接的绑定：** Runtime 会将会话绑定至发起方的账号、App 以及在线对端连接（`realtimeSessionId` + `generation`）。一旦对端断开或权限被撤销，Runtime 立即释放上游连接；重连后必须重新打开新会话。
- **显式轮次控制：** 调用方可按场景选择 `owner-controlled` 搭配 `manual` 轮次检测（如下例），追加文本或 PCM 音频帧后触发 `start-response` 或 `interrupt`，并在 `finally` 中关闭会话。

<<< ../../../examples/sdk/12-storage-and-agents.ts#ai-realtime

## 视觉与视频帧会话

- **`RuntimeAiVisualSessionService`（`client.ai.visualSessions`）：** 提供 `open`、`append`、`interrupt`、`waitForEnd` 与 `close`，用于连续视觉输入与事件回传。
- **`RuntimeAiVideoSessionService`（`client.ai.videoSessions`）：** 提供 `OpenVideoSession`、`SubmitVideoSessionFrame`、`ReadVideoSessionResult` 与 `CloseVideoSession`，面向本地桌面载体处理逐帧视频分析或变换。

## 背压控制、顺序保证与远程通道限制

- **严格保序与消息分包：** 文本流严格保证增量顺序，并将内容分片、思考摘要、工具调用、用量统计与终态事件封装在独立结构中。
- **有界缓冲与并发配额：** Runtime 实施 `globalConcurrencyLimit`（默认 `8`）、`perAppConcurrencyLimit`（默认 `2`）、有界流缓冲区与订阅超时回收，防止慢消费者拖垮本机内存。
- **远程 WebRTC 通道约束（`nimi-runtime-v1`）：** 单个直连对端最多同时进行 16 个活跃调用，单帧载荷上限 16 KiB（重组后单条消息上限 32 MiB 内容 + 1 MiB 协议头），请求 ID 必须为严格递增的非零 `uint32`，杜绝断线分片被重放。

## 相关文档

- [多模态能力与媒体托管](/zh/runtime/multimodal)
- [音色资产全生命周期](/zh/runtime/voice-asset-lifecycle)
- [传输、重试与错误处理](/zh/sdk/transport-and-error)

## Source Basis

- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`proto/runtime/v1/ai.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/ai.proto)
- [`proto/runtime/v1/ai_realtime.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/ai_realtime.proto)
- [`examples/sdk/05-scenario-job.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/05-scenario-job.ts)
- [`examples/sdk/12-storage-and-agents.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/12-storage-and-agents.ts)

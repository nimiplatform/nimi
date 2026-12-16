<!-- nimi-docs: {"authority":["rule.nimi.sdks.feature-clients.local-app-text-behaviors"],"sources":["app-tools/templates/default-starter/src/main.ts","examples/sdk/01-first-call.ts","examples/sdk/02-streaming.ts","examples/sdk/advanced/raw-stream-turn.ts","sdks/typescript/core/ai/local-app-model.ts"]} -->

# 获取回复与流式显示文本

把输入框接到用户选择的模型。需要**一次拿到整段回复**时用 `client.ai.scenario.execute`。需要**边生成边预览、允许中途停止**时用 `createNimiLocalAppTextModel`。

想先看到运行效果，可以[启动默认模板](/zh/start/create-an-app)。下面的代码片段放在应用内，`nimi.app.yaml` 需要声明 `runtime.consume` 和名为 `main` 的 `text.generate` 槽位。App Shell 负责连接 Runtime，Runtime 按用户配置调用本地、外部或云端模型。

## 1. 获取当前会话的客户端

等 `<nimi-shell>` 初始化完成后，检查当前会话与槽位。若还需要登录、连接或选模型，打开 Nimi Center，先让用户完成设置。

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function getReadyClient(): Promise<NimiAppRuntimeClient | null> {
  const shell = await waitForNimiShell();
  if (!shell.scope) {
    shell.openCenter({ section: 'account' });
    return null;
  }
  const slot = shell.getSlotState('main');
  if (!slot || slot.source === 'unset' ||
      !['local-configured', 'cloud-configured', 'external-configured'].includes(slot.posture)) {
    shell.openCenter({ section: 'models', slotId: 'main' });
    return null;
  }

  return shell.scope.client;
}
```

如果 `getReadyClient()` 返回 `null`，等用户完成设置后再由用户提交。已选模型仍可能尚未就绪。调用时传入 `shell.scope.signal`（或通过 `AbortSignal.any([shell.scope.signal, stopController.signal])` 与“停止”按钮合并），确保切换账号或会话撤销时在途请求自动中止。同时监听 `nimi:scope-change`、`nimi:slot-change` 和 `nimi:revoked`，及时更新界面并丢弃旧会话的返回内容。详见 [App Shell](/zh/build/app-shell)。

## 2. 单轮同步文本生成

如果业务只需要一次完整的非流式回复，直接调用 `client.ai.scenario.execute` 并传入 `{ type: 'text-generate', messages }`。可在第二个参数中指定 `selection: { slotId }`、`signal` 或 `timeoutMs`。需要检查 `finishReason`、`usage` 或 `traceId` 时直接使用 `answerWithMetadata`：

<<< ../../../examples/sdk/01-first-call.ts#call-options

若只需要纯文本，可在其上封装 `answer`（或参考[完整 TypeScript 示例](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/01-first-call.ts)），调用 `answer(client, '请概括这条笔记：评审改到周五。', 'main')` 即可：

<<< ../../../examples/sdk/01-first-call.ts#first-call

## 3. 流式输出与主动取消（推荐做法）

面向交互式界面时，推荐使用 `@nimiplatform/sdk/ai` 导出的 `createNimiLocalAppTextModel` 封装 `client.ai`。它底层复用 `client.ai.text.streamTurn`，并自动处理 `AbortSignal` 绑定、流关闭清理、清理阶段异常合并以及 Runtime 错误归一化。

流式传输中收到的增量文本只是中间片段，**只有在收到终态 `done` 事件后才能确认本轮生成已完整结束**：

<<< ../../../examples/sdk/02-streaming.ts#stream-answer

将界面上的“停止生成”按钮绑定到 `AbortController`，即可立即中断流并通知 Runtime 停止推理：

<<< ../../../examples/sdk/02-streaming.ts#stream-with-abort

如果需要保持同一套 `NimiAiModel` 调用形态但强制走单次同步执行，可传入 `executionMode: 'sync'`；若业务要求数据严禁离开本机，可传入 `routePolicy: 'local-only'` 拒绝非本地路由。

## 4. 直接消费底层 `streamTurn` 的防御式写法

常规 App 优先使用 `createNimiLocalAppTextModel`。只有当你需要直接读取底层 `client.ai.text.streamTurn` 事件时，才需要手写消费循环，此时务必守住三条约束：

1. 在建立流之前、宿主返回流句柄之后以及处理每条缓冲事件之前，都调用 `signal?.throwIfAborted()` 检查取消态。
2. 在 `finally` 块中确保 `stream.cancel()` 只执行一次，覆盖正常结束、用户取消与异常中断所有分支。
3. 当主流程已抛出 `NimiError` 且清理阶段 `stream.cancel()` 也失败时，通过 `AggregateError` 保留主错误及其 `interruption.resubmitDisposition`、`traceId` 等关键字段，不能被清理异常覆盖。

<<< ../../../examples/sdk/advanced/raw-stream-turn.ts#raw-stream-turn

## 5. 常见故障排查

处理调用失败时，应检查 `NimiError` 的结构化字段（`reasonCode`、`actionHint`、`traceId`、`interruption`），而不要匹配报错文案。完整错误分流工具参见[传输、错误处理与测试](/zh/sdk/transport-and-error)。

| 现象 / Reason Code | 根因 | 处理建议 |
| --- | --- | --- |
| `AI_CONFIG_NOT_FOUND`（或 `shell.getSlotState('main')` 处于未选择状态） | 目标槽位（默认为 `main`）尚未在 Nimi Center 中选定模型或路由。 | 唤起 Nimi Center（`shell.openCenter({ section: 'models', slotId: 'main' })`），引导用户绑定本地 Loadout、外部服务或云端模型。 |
| `AI_LOADOUT_NOT_CONFIGURED` | 主机本地 Loadout 组装或主模型执行目标不完整（或所选槽位对应的本地 Loadout 配置未完成）。 | 在 Nimi Center 改选可用路由，或前往桌面端 Home 补全该本地 Loadout 与主模型配置。 |
| `AI_MODEL_NOT_READY` 或 `AI_CONNECTOR_CREDENTIAL_MISSING` | 所选本地模型资源尚未在 Nimi Home 中准备完毕，或云端连接器缺少有效凭证。 | 引导用户在 Nimi Home 完成本地模型准备或补全连接器凭证。 |
| `LOCAL_APP_OPERATION_UNAVAILABLE` | 当前生效的清单声明代次未覆盖 `runtime.consume`（或所调用的操作域）。 | 在 `nimi.app.yaml` 的 `app_access` 中补齐 `runtime.consume`，重新执行 `sync` 与 `check`，更新或重新注册应用并建立新会话（`app_access` 按清单声明派生，并非 Home 中的逐项开关）。 |
| `LOCAL_APP_SESSION_REVOKED` 或 `LOCAL_APP_ACCESS_DENIED` | 受保护会话已过期、被撤销、因注册或账号变更而失效，或调用方断言未通过（也可能是远程来源在 PC Home 中被暂停）。 | 在 Nimi Center 重新建立会话，或检查 PC Home **连接与接入** 中的远程来源状态。 |
| `RUNTIME_UNAVAILABLE` 或 `SDK_RUNTIME_REMOTE_UNAVAILABLE` | 本地 Runtime 服务未启动，或远程 WebRTC 直连已断开。注意：`classifyOfflineError(err)` 对 `RUNTIME_UNAVAILABLE` 返回 `'runtime'`，但对 `SDK_RUNTIME_REMOTE_UNAVAILABLE` 返回 `null`。 | 同时检查 `shell.snapshot.runtime.status` 与准确 `reasonCode`（`RUNTIME_UNAVAILABLE` / `SDK_RUNTIME_REMOTE_UNAVAILABLE`），再提示用户启动 Nimi Home 或重新连接；排查步骤见[故障排查](/zh/start/troubleshooting)。 |
| `AI_CONTENT_FILTER_BLOCKED` | 发往云端的请求触发了 Runtime 出站风控策略。 | 展示诊断信息并提示用户修改输入内容，策略细节见[AI 风控与内容安全](/zh/runtime/ai-risk-control)。 |

## 下一步

- [结构化结果与工具调用](/zh/sdk/tools-and-structured) — 接入 JSON Schema 输出、多步工具循环、向量嵌入、重排与 `text-decide`。
- [AI 配置与槽位](/zh/sdk/ai-config-surface) — 管理多槽位路由、账号默认配置填充与 `LOCAL_ONLY` 限制。
- [框架适配器](/zh/sdk/adapters) — 将 `client.ai` 接入 Vercel AI SDK 7。
- [Kit UI 组件](/zh/build/kit-ui) — 复用对话、媒体与平台级基础组件。

## Source Basis

- [`app-tools/templates/default-starter/src/main.ts`](https://github.com/nimiplatform/nimi/blob/main/app-tools/templates/default-starter/src/main.ts)
- [`examples/sdk/01-first-call.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/01-first-call.ts)
- [`examples/sdk/02-streaming.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/02-streaming.ts)
- [`examples/sdk/advanced/raw-stream-turn.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/advanced/raw-stream-turn.ts)
- [`sdks/typescript/core/ai/local-app-model.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/local-app-model.ts)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)

<!-- nimi-docs: {"authority":["rule.nimi.runtime.integration.admission","rule.nimi.runtime.integration.app-provider-asset-transfer","rule.nimi.runtime.integration.provider-replacement","rule.nimi.runtime.integration.snapshot-observation","rule.nimi.sdks.feature-clients.integrations"],"sources":["sdks/typescript/core/app/local-app-runtime-platform-integration.ts","sdks/typescript/core/app/portable-client.ts","sdks/typescript/core/app/local-app-runtime-platform-activity.ts","runtime/internal/grpcserver/remote_transport.go","runtime/internal/services/integration/provider.go","runtime/internal/services/integration/service.go","runtime/internal/services/integration/store.go","apps/harness/src-electron/integration-tools.ts","apps/harness/src-electron/session-provider.ts"]} -->

# 让应用和服务协作

比如，你的文档编辑器可以保留自己的文件与编辑界面，同时允许其他应用请求翻译。用户决定哪些应用能发起请求。译文需要审阅时，编辑器还可以发布一条待办，方便用户回到原文档。

| 你想做什么 | 接口 | 在 `app_access` 中声明 |
| --- | --- | --- |
| 查找并调用已连接服务或其他应用的操作 | `client.integration.listCatalog` 和 `invoke` | `integration.consume` |
| 让其他应用调用你的功能 | 本机 PC 宿主上的 `client.integration.registerProvider` | `integration.provide` |
| 发布通知，或带用户回到某个具体对象 | `client.activity.put` 和 `open` | `app.activity` |

同一个应用可以提供能力，也可以调用别人的能力。工作流程、业务对象和结果仍由应用管理。两种角色都可以独立于 Agent 工作。如果希望已有伙伴使用你的应用工具，见[邀请伙伴参与工作](/zh/runtime/agents-and-memory#agent-work)。

## 调用一项操作 {#consume}

1. 在清单中声明 `integration.consume`。用户在 **Nimi Home → 集成** 中连接外部服务或选定应用提供方，再把具体操作授权给你的应用。连接凭据由 Runtime 保管。
2. 用 `listCatalog()` 查找目标，核对提供方和操作，检查 `available`、`permittedOperations` 和当前输入结构。若有多个匹配目标，让用户选择。
3. 将选定的 `targetRef` 传给 `invoke`，保存 `callId`。稍后可以用同一张回执查询结果，避免重复执行。

用户可以为不同应用分别授权和撤销。一份授权可以持续使用，Harness 等应用仍可能就具体写入请求确认。若操作未获授权或会话中途被撤销，`invoke` 会失败并返回 `reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE'`，同时在 `asNimiError(error).details?.reasonMetadata?.integration_reason`（桌面端）或 `error.message`（远程端）中携带 `'INTEGRATION_PERMISSION_REQUIRED'`；捕获后应引导用户前往 **Nimi Home → 集成** 授权。

### `client.integration` 方法

桌面应用和已授权远程连接的网页、Android 应用共用前六个方法。最后一项按客户端能力提供。

| SDK 方法 | 对应 RPC | 可用范围与用途 |
| --- | --- | --- |
| `listCatalog()` | `ListIntegrationCatalog` | 查询当前应用可见的应用提供方和外部连接，包括 `operations` 与 `permittedOperations`。 |
| `listConnections()` | `ListIntegrationConnections` | 仅查询已配置的外部连接。 |
| `invoke({ targetRef, operation, inputJson, files? })` | `InvokeIntegrationCall` | 标准方法（本机与远程）。发起一次类型化集成调用（`inputJson` 上限 256 KiB，可指定文件输入和结果位置）。 |
| `getCall({ callId })` | `GetIntegrationCall` | 标准方法（本机与远程）。查询调用状态（`accepted`、`completed`、`failed`、`canceled`、`unconfirmed`）与 `resultJson`。 |
| `listCalls({ limit })` | `ListIntegrationCalls` | 标准方法（本机与远程）。获取近期调用历史（`limit` 上限 `100`）。 |
| `cancelCall({ callId })` | `CancelIntegrationCall` | 请求取消当前会话的调用。已经送达的写入可能已生效。 |
| `subscribeSnapshots?(query, { signal })` | `SubscribeIntegrationSnapshots` | 远程应用可订阅在线应用提供方返回的 `{ cursor, resultJson }` 更新。 |

调用前确认客户端提供 `subscribeSnapshots`，且用户已授权对应的只读操作。标记 `snapshotRead: true` 的操作只能通过订阅观察，直接 `invoke` 会被拒绝。本地 `NimiLocalAppIntegrationClient` 没有快照订阅接口。

### 根据回执判断结果

以下 TypeScript 片段假设该操作只有一个符合条件的提供方。它只查询一次状态，返回时仍可能是 `accepted`。

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { asNimiError, isJsonObject } from '@nimiplatform/sdk/types';

function isIntegrationPermissionRequired(error: unknown): boolean {
  const err = asNimiError(error);
  if (err.reasonCode !== 'LOCAL_APP_OPERATION_UNAVAILABLE') {
    return false;
  }
  const metadata = err.details?.reasonMetadata;
  if (isJsonObject(metadata) && typeof metadata.integration_reason === 'string'
      && metadata.integration_reason.trim()) {
    return metadata.integration_reason.trim() === 'INTEGRATION_PERMISSION_REQUIRED';
  }
  return err.message === 'INTEGRATION_PERMISSION_REQUIRED';
}

export async function runPermittedIntegration(
  client: NimiAppRuntimeClient,
  operationName: string,
  payload: Record<string, unknown>,
) {
  const targets = await client.integration.listCatalog();
  const target = targets.find(
    (item) => item.available && item.permittedOperations.includes(operationName),
  );
  if (!target) {
    const knownTarget = targets.find((item) =>
      item.operations.some((op) => op.name === operationName),
    );
    if (knownTarget && !knownTarget.available) {
      throw new Error(`提供方 "${knownTarget.displayName}" 当前离线，请先在桌面端打开它。`);
    }
    throw new Error(`请提示用户在 Nimi Home -> 集成 中授予操作 "${operationName}" 的权限。`);
  }

  try {
    const call = await client.integration.invoke({
      targetRef: target.targetRef,
      operation: operationName,
      inputJson: JSON.stringify(payload),
    });

    if (call.status === 'accepted') {
      return client.integration.getCall({ callId: call.callId });
    }
    return call;
  } catch (error) {
    if (isIntegrationPermissionRequired(error)) {
      throw new Error('请提示用户在 Nimi Home -> 集成 中授予此操作权限。');
    }
    throw error;
  }
}
```

| 状态 | 应用可以怎么做 |
| --- | --- |
| `accepted` | 保存回执，用 `getCall` 查询同一次调用，允许用户继续其他工作。 |
| `completed` | 读取返回值，按业务含义判断进度。如果返回的是新任务 ID，任务可能才刚开始。结果过期后仍可查到回执，此时可能看到 `INTEGRATION_RESULT_EXPIRED`。 |
| `failed` 或 `canceled` | 告知结果并保留草稿，让用户决定下一步。 |
| `unconfirmed` | 写入可能已经送达。先检查目标系统的实际状态，再让用户决定是否重试。 |

## 向其他应用提供能力 {#provide}

只要受保护的本机 PC 宿主会话与处理程序仍在运行，应用就能通过 `RuntimeIntegrationService` 提供操作。跨端 `NimiAppRuntimeClient` 公开消费接口，提供方方法见本机 `NimiLocalAppIntegrationClient`。远程网页和 Android 客户端可以消费能力，连接和授权只能在 Nimi Home 中管理。

1. 声明 `integration.provide`。从 `@nimiplatform/sdk/app` 导入 `getLocalIntegrationProvider`，传入当前客户端。本机支持时，用 `registerProvider({ integrationId, displayName, operations, skill })` 登记操作的名称、用途、输入输出 JSON Schema、`effect`、`retryPolicy: 'none'` 和 `supportsCancel: false`。每次提交完整声明。撤下或改变操作范围会使相应许可失效。仅更新显示文案不影响权限。
2. 用 `pollProvider({ waitMs })` 取出 `calls`，最长等待 25,000 毫秒。处理 `canceledCallIds`，按 Runtime 签发的 `consumerRef` 核对业务对象归属。
3. 用 `completeProvider({ callId, resultJson, errorCode, output? })` 交付结果，长期进度由应用保管。仅用于快照订阅的读操作声明 `snapshotRead: true`，不传文件。
4. 停止服务时用 `unregisterProvider({ targetRef })`（`UnregisterIntegrationProvider`）注销。目录可以保留已离线提供方的介绍（`available: false`）；对离线或被撤销授权的提供方发起调用会直接失败，不会自动拉起对应应用。

### 一次操作接收文件并返回结果

以下接口需要配套升级的 SDK、宿主、Runtime 和应用。SDK 0.26.0 发行包不支持这组文件字段和 `getLocalIntegrationProvider`。普通 JSON 调用省略 `files`。在 `effect: 'write'` 的操作说明里加入以下 `files` 字段，约定一至两份 ZIP 和一份 PNG。

```ts
const files = {
  minInputs: 1, maxInputs: 2,
  inputMediaType: 'application/zip', outputMediaType: 'image/png',
}
```

调用方通过 `invoke({ targetRef, operation, inputJson, files: { inputs, outputPath } })` 传入有序材料。`inputs` 每项为 `{ relativePath, source: { sha256, mediaType, sizeBytes } }`，使用己方受管存储写入时返回的元数据。`outputPath` 必须是己方尚未占用的相对路径。每份文件大于零且不超过 32 MiB，最多八份输入，合计最多 64 MiB。没有输入时数量填 0、类型填空串、输入列表为空。没有输出时类型和结果路径填空串。`*/*` 表示接受任意受管类型。

提供方先核对元数据与对象授权，再用同一 `callId` 接收输入。下例的 `inspectAndSave` 由应用实现，按顺序读取己方文件，并返回结构化结果与写入己方存储的 `output`。它和单项输入使用相同的来源结构。

```ts
const destinations = call.inputAssets.map(() => `inbox/${crypto.randomUUID()}`)
const receipt = await provider.completeProvider({
  callId: call.callId, receiveInputs: { destinations }, errorCode: '', resultJson: '',
})
if (!receipt.accepted) return
const { result, output } = await inspectAndSave(destinations)
await provider.completeProvider({
  callId: call.callId, resultJson: JSON.stringify(result), errorCode: '', output,
})
```

无输入时跳过接收步骤。接收成功只表示文件已经送达。后续处理失败时，仍应报告失败并清理己方临时文件。用 `getCall` 查询原请求，`receivedInputs` 表示按顺序已确认送达的份数，缺失时不能推断为零。

在 Harness 中，若后续操作需要使用本会话中某次文件交付返回的编号，可在输入 Schema 的该字符串属性上标注 `"x-receipt-from": "原操作名"`。例如 `document.translationStatus` 的 `requestId` 来自 `document.requestTranslation` 的同名输出字段。Harness 只允许选择当前会话、同一提供方的相应结果。此提示不会自动调用操作，也不能代替接收端的主体与对象检查。

参考 Harness 的两段实现。它既能[查找已授权的其他操作](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/integration-tools.ts)，又能[让其他应用使用自己的会话能力](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/session-provider.ts)。提交任务、查询回执和读取回答是三个独立操作。

## 连接外部服务

Home 支持 `mcp`、`telegram`、`weixin`、`feishu`、`qq-official` 和 `onebot-v11`。接入 MCP 后，工具说明和参数结构会出现在同一目录。调用方仍然通过 `client.integration` 使用已授权的操作。Home 负责配置（`putConnection`、`startConnectionSetup`）、查询（`getManagement`）、移除连接（`removeConnection`）和调整授权（`setPermission`）。

## 让用户回到原应用 {#activity}

草稿需要审阅时，可以通过 `RuntimeAppActivityService`（`proto/runtime/v1/app_activity.proto`）发布待办。同一账号下所有具备 `app.activity` 的应用都能读到已发布字段，包括自定义数据。请把私人内容留在编辑器内。打开待办不会给其他应用授予文件访问权，标记已读也不会自动完成任务。

- **发布与更新：** `client.activity.put` 可发布 `'activity'` 或 `'todo'`（`todoState` 取 `'open' | 'completed' | 'cancelled'`，且必须携带 `objectRef`），附带递增 `revision`、`attention` 提醒标志、带版本后缀的 `type`（如 `my-app.review.v1`；`nimi.runtime.` 前缀保留给 Runtime）以及上限 32 KiB 的 `data` JSON。
- **查询、订阅与已读：** `client.activity.list` 返回分页记录与 `baselineChangeSeq`，随后传入 `client.activity.subscribe({ afterChangeSeq })` 持续接收 `upsert` / `remove` 变更，并通过 `client.activity.markRead({ activityId, displayedRevision })` 标记已读。
- **跨 App 打开跳转：** 来源 App 注册 `client.activity.onOpenRequest(handler)` 时，必须核验当前登录账号能否打开 `req.objectRef` 并实际完成页面导航后，**才能**返回 `'opened'`（绝不能仅凭字符串比对就直接确认打开；对象不存在或当前无法进入时返回 `'object-unavailable'`）。消费方调用 `client.activity.open({ activityId })` 时，桌面端 Home 可拉起或聚焦本机来源 App；远程端则仅投递给当前已在线的处理器，不会远程拉起桌面目标。

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function publishAndHandleActivity(
  client: NimiAppRuntimeClient,
  openLocalDraftForCurrentAccount: (
    objectRef: string,
  ) => Promise<'opened' | 'not-found' | 'unavailable'>,
) {
  // 发布一条指向 App 内部对象的版本化待办
  await client.activity.put({
    key: 'draft-42',
    revision: 1,
    kind: 'todo',
    todoState: 'open',
    attention: true,
    title: '审阅已生成的摘要',
    objectRef: 'draft-42',
    type: 'notes-app.summary-review.v1',
    occurredAt: new Date(),
  });

  // 响应来自 Nimi Home 或其他 App 的跳转打开请求
  const registration = client.activity.onOpenRequest(async (req) => {
    const result = await openLocalDraftForCurrentAccount(req.objectRef);
    // 仅在核验当前已登录账号可访问该对象并完成实际跳转后返回 'opened'；
    // 未找到或不可用时如实返回 'object-unavailable'。
    return result === 'opened' ? 'opened' : 'object-unavailable';
  });

  return registration;
}
```

## 跨 App 消息通道（`RuntimeAppService`）

在 Runtime gRPC 层，`RuntimeAppService`（`proto/runtime/v1/app.proto`）除了负责受保护启动与私有 JSON/资产存储外，还提供 `SendAppMessage` 与 `SubscribeAppMessages` 用于受监管的 App 间消息传递。若需求面向跨 App 能力调用或用户可见的待办与通知，优先使用具备显式权限与跳转契约的 `client.integration` 和 `client.activity`。

## 相关文档

- [应用存储与权限访问](/zh/build/storage-and-access)
- [App Access 权限域参考](/zh/reference/app-access)
- [账号会话、JWT 校验与远程直连访问](/zh/runtime/account-and-session)

## Source Basis

- [`.nimi/spec/runtime/integration.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/integration.authority.yaml)
- [`.nimi/spec/runtime/delegation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/delegation.authority.yaml)
- [`.nimi/spec/runtime/app-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/app-surface.authority.yaml)
- [`proto/runtime/v1/integration.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/integration.proto)
- [`proto/runtime/v1/app_activity.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/app_activity.proto)
- [`proto/runtime/v1/app.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/app.proto)
- [`sdks/typescript/core/app/local-app-runtime-platform-integration.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-integration.ts)
- [`sdks/typescript/core/app/portable-client.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/portable-client.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-activity.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-activity.ts)
- [`runtime/internal/grpcserver/remote_transport.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/grpcserver/remote_transport.go)
- [`runtime/internal/services/integration/provider.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/integration/provider.go)
- [`runtime/internal/services/integration/store.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/integration/store.go)
- [`runtime/internal/services/integration/service.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/integration/service.go)
- [`apps/harness/src-electron/integration-tools.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/integration-tools.ts)
- [`apps/harness/src-electron/session-provider.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/session-provider.ts)

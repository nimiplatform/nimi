<!-- nimi-docs: {"authority":["rule.nimi.sdks.feature-clients.r014"],"sources":["sdks/typescript/core/app/local-app-runtime-platform-ai-config.ts","sdks/typescript/core/ai/capability-configuration.ts","examples/sdk/03-ai-config.ts","app-tools/lib/app-ast-checks.mjs"]} -->

# 让用户为不同功能选择模型

笔记应用可以用 `main` 生成摘要，用 `embed` 建立搜索索引。在 `nimi.app.yaml` 中声明两个槽位，让用户在 **Nimi Center** 分别选模型。请求只需指定对应槽位，Runtime 通过 `AIConfig` 保存选择，更新时检查版本。

用户在 Home 准备好的模型或连接器可以供多个应用使用。在笔记应用里更换摘要模型，其他应用的选择保持不变。

## 三种配置作用域

Runtime 将 `AIConfig` 明确划分为三类独立作用域，防止单个 App 的设置意外覆盖全局偏好或 LocalAgent 配置：

| 作用域 | 主键 | 归属与修改方式 | 说明 |
| --- | --- | --- | --- |
| **账号默认配置（Account Default）** | 按当前登录账号 | Nimi Home 设置 | 用户级的默认本地 / 外部服务 / 云端选择，用于在新装 App 或空槽位初始化时填充默认路由。 |
| **App 槽位 AIConfig** | 按 `(app, slotId)` | Nimi Center（`<nimi-shell>`、`shell.openCenter`）与 `client.aiConfig` | 默认槽位为 `'main'`；合法 `slotId` 须匹配 `^[a-z][a-z0-9_-]{0,31}$`。单个 App 可声明多个槽位（例如 `main` 用于对话、`embed` 用于索引、`vision` 用于图像生成）。 |
| **LocalAgent 共享 AIConfig** | 按当前登录账号（所有 LocalAgent 共享） | Agent Center 与 `client.agentConfigure.sharedAIConfig` | 同一账号下的所有 LocalAgent 共用一份配置，覆盖固定参与角色（`conversation.primary`、`memory.embedding`、`conversation.input.voice`、`conversation.output.voice`、`conversation.realtime`、`conversation.action.image`）。 |

## 打开模型选择界面

在普通第三方 App 中，模型选择器界面统一归属 **Nimi Center**（`@nimiplatform/app-shell`）。只需在工具栏放置 `<nimi-model-pill slot-id="main">`，或在发起推理前检查 `shell.getSlotState(slotId)`；一旦槽位未配置或未就绪，直接调用 `shell.openCenter({ section: 'models', slotId })` 交给 Nimi Center 处理：

<<< ../../../examples/sdk/03-ai-config.ts#slot-posture

在应用内使用 `<nimi-model-pill>` 或 `shell.openCenter`。Kit 的 `ModelConfigAIConfigSurface` 与 `AppModelConfigSurface` 供 Home 和 Agent Center 等受信任界面使用。普通应用导入这些组件会触发 App Tools 的静态检查错误。

## 通过 `client.aiConfig` 读写槽位配置

`NimiAppRuntimeClient['aiConfig']` 暴露 5 个绑定当前 App 身份的方法（Runtime 直接从受保护会话识别当前 App，无需传入 `appId` 或账号 ID）：

| 方法 | 作用 |
| --- | --- |
| `get({ slotId?, includeRecords? })` | 读取指定槽位的配置快照（`config`、`revision`、`effectiveSelections`）；传入 `includeRecords: true` 可同时列出当前 App 全部槽位记录。 |
| `seedFromAccountDefault({ slots })` | 从用户的账号默认配置填充空槽位；已有配置的槽位保持原样不被覆盖。 |
| `listOptions(query)` | 查询 Runtime 校验过的可用选项，不暴露任何密钥或原始供应商配置。 |
| `overwrite({ slotId?, expectedRevision, capabilities })` | 基于乐观版本号校验，原子替换目标槽位的完整能力意图列表。 |
| `deleteSlot({ slotId, expectedRevision })` | 带版本号校验地删除不再使用的命名槽位。 |

### 1. 用账号默认配置填充空槽位

App 首次启动时可调用 `seedFromAccountDefault` 初始化尚未绑定的槽位。若某个槽位禁止数据出本机，可在槽位声明中指定 `routePolicy: 'local-only'`（对应 Runtime 枚举 `RoutePolicyConstraint.LOCAL_ONLY`）：

<<< ../../../examples/sdk/03-ai-config.ts#seed-defaults

返回结果包含 `{ seededSlots, missingSlots }`。凡是出现在 `missingSlots` 中的槽位，说明账号默认配置中尚无匹配项，仍需通过 Nimi Center 引导用户选择（或在 Nimi Home 中准备本地模型）。

### 2. 无密钥枚举可用选项

`client.aiConfig.listOptions(query)` 支持六种查询类型：

- `{ kind: 'local-loadouts', capabilityContract, search? }` — 已准备好的本地 Loadout 及其就绪/校验状态。
- `{ kind: 'cloud-connectors', capabilityContract, search? }` — 已配置的云端连接器（`connectorRef`、`provider`、`state`）。
- `{ kind: 'cloud-targets', capabilityContract, connectorRef, search?, refreshLive? }` — 指定连接器下的可用云端模型目标。
- `{ kind: 'external-executors', capabilityContract, search? }` — 已接入的本机 / 局域网 / 云端外部执行器（`ollama`、`comfyui_server`、`comfy_api_v2`）。
- `{ kind: 'external-targets', capabilityContract, executorRef, search? }` — 指定外部执行器暴露的模型或工作流目标。
- `{ kind: 'preset-voices', slotId? }` — 当前槽位语音合成可用的预置音色列表。

<<< ../../../examples/sdk/03-ai-config.ts#list-options

### 3. 带 `expectedRevision` 乐观并发控制的原子覆盖

每条能力意图（`NimiPortableAppAIConfigIntent`）由以下字段组成：

- `capabilityContract`：能力契约标识，如 `'text.generate'`、`'text.embed'`、`'image.generate'`、`'audio.synthesize'`。
- `requiredFeatures`：目标模型必须支持的特性列表。
- `defaults` *（可选）*：通过 `@nimiplatform/sdk/ai` 导出的 `nimiRuntimeJsonToProtoStruct` 编码为 Runtime protobuf `Struct` 的可移植场景默认参数（与宿主机 GPU / 硬件配置解耦）。
- `route`：显式路由目标联合类型：
  - `{ oneofKind: 'local', local: {} }` — 绑定到本机对应能力当前激活的 Local Loadout，不直接引用物理文件路径。
  - `{ oneofKind: 'cloud', cloud: { connectorRef, target } }` — 绑定到已配置的云端连接器及 `CloudModelTarget`。
  - `{ oneofKind: 'external', external: { executorRef, targetRef } }` — 绑定到外部执行器目标（例如本地 Ollama 或 ComfyUI）。

由于 `overwrite` 会整份替换 `(app, slotId)` 下的能力列表，写入前请先读取快照、保留未修改的能力项，并传入 `current.revision` 作为 `expectedRevision`：

<<< ../../../examples/sdk/03-ai-config.ts#overwrite-slot

检查返回的 `result.outcome`：

- `'committed'`：写入成功，返回最新的 `config` 与更新后的 `revision`。
- `'conflict'`（`reasonCode: 'AI_CONFIG_REVISION_CONFLICT'`）：其他窗口或 Nimi Center 抢先修改了该槽位。此时应将返回的最新 `result.config` 与 `result.revision` 呈现给用户确认，不要静默重试强覆盖。

### 4. 删除闲置槽位

当业务不再需要某个自定义槽位时，携带最新版本号调用 `deleteSlot`：

```ts
const current = await client.aiConfig.get({ slotId: 'draft-helper' });
const result = await client.aiConfig.deleteSlot({
  slotId: 'draft-helper',
  expectedRevision: current.revision,
});
if (result.outcome === 'conflict') {
  // 重新加载槽位状态并交由用户确认后再删除。
}
```

## `LOCAL_ONLY` 路由约束与 Fail-Closed 原则

当隐私或离线场景要求推理严格留在本地时，可在槽位声明、`seedFromAccountDefault` 或 `createNimiLocalAppTextModel(client.ai, { slotId, routePolicy: 'local-only' })` 中启用 `'local-only'`（`RoutePolicyConstraint.LOCAL_ONLY`）。Runtime 会在数据离开本机前直接拒绝任何非本地目标。

Runtime 在所有槽位上贯彻 Fail-Closed 约束：

- 不可用时绝不静默从本地回退到云端，也不存在隐式 `auto` 切换。
- 不允许在单次请求中临时注入 API Key、强改供应商或绕开 Runtime 直连外部 HTTP 接口。
- 缺少配置、特性不满足或本地资源未就绪时，一律返回标准 `ReasonCode`（如 `AI_CONFIG_NOT_FOUND`、`AI_LOADOUT_NOT_CONFIGURED`、`AI_MODEL_NOT_READY`），交由 App 向用户给出明确指引。

## Source Basis

- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)
- [`sdks/typescript/core/app/local-app-runtime-platform-ai-config.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-ai-config.ts)
- [`sdks/typescript/core/ai/capability-configuration.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/capability-configuration.ts)
- [`examples/sdk/03-ai-config.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/03-ai-config.ts)
- [`app-tools/lib/app-ast-checks.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-ast-checks.mjs)
- [`kit/features/agent-center/src/components/AgentCenterAIConfigSection.tsx`](https://github.com/nimiplatform/nimi/blob/main/kit/features/agent-center/src/components/AgentCenterAIConfigSection.tsx)

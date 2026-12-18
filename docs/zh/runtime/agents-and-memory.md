# LocalAgent、形象表现与 Cognition 记忆

比如，写作应用可以请用户的伙伴回忆项目名称，配合应用自己的工具整理简报。工作可以使用已授权的记忆，原始私聊仍留在对话中。若用户要接着聊天，则打开同一位伙伴的会话。

| 用户希望 | 应用接口 | 可以延续的内容 |
| --- | --- | --- |
| 在另一款应用继续聊天 | `client.conversation` | 获得对话权限的应用可以打开同一条已提交的对话 |
| 请伙伴在当前应用完成任务 | [`client.agentWork`](#agent-work) | 所选伙伴的身份、模型策略与已授权的记忆 |
| 让伙伴出现在桌面上 | `client.embodiment` | 指定作品、展示信号与获准音频 |
| 在其他应用看到进度 | [`client.activity`](/zh/runtime/integrations#activity) | 你的应用主动发布的字段 |

Runtime 负责运行 LocalAgent 并组织每一轮的上下文。Cognition 在 Runtime 进程内管理伙伴的长期记忆和 Agent Source 索引。

```text
  已授权 App（织羽、Avatar、Harness、NimiUtopia 与第三方 App）
        |  @nimiplatform/sdk（client.agents / conversation / agentWork /
        |                     embodiment / agentConfigure.memory）
        v
  +-------------------------------------------------------------------+
  |  Runtime（RuntimeAgentService + AgentSessionService）             |
  |  - LocalAgent 身份、句柄、AppAccess 鉴权与共享 AIConfig            |
  |  - 大脑上下文通道、持久对话锚点、Utopia 自主生活循环                |
  |  - agent.work 工具协作流与仅含元数据的形象表现流                    |
  +--------------------------------+----------------------------------+
                                   |  进程内强类型 Runtime-Bridge
                                   v
  +-------------------------------------------------------------------+
  |  Nimi Cognition V1（nimi-cognition — cognition.NewV1Owner(dir)）  |
  |  1. cognition-memory-v1.sqlite3        （单 Agent 长期记忆库 +     |
  |                                         FTS/向量派生索引 +         |
  |                                         遗忘屏障 Forget Barrier）  |
  |  2. cognition-agent-source-v1.sqlite3  （快照绑定的类型化           |
  |                                         Agent Source 语料表）      |
  +-------------------------------------------------------------------+
```

## 继续一段对话

- **每个 LocalAgent 拥有唯一持久对话：** 同一 LocalAgent 在所有已授权 App 间共享单个持久对话锚点（`conversationAnchorId`），在织羽或其他伙伴 App 中继续交流都会衔接同一条上下文。App 只能持有作用域限定在当前连接内的不透明 `agentHandle`，不会跨信任边界接触原始内部 Agent ID。
- **确定性上下文通道：** 每一轮推理前，Runtime 按固定通道编排提示词预算（例如 `runtime_policy`、`source_identity`、`source_behavior`、`world_context`、`relationship_context`、`canonical_memory`、`cognition_source`、`conversation_summary`、`conversation_history`、`app_work`、`life_context` 与 `current_user_turn` 等），并通过 `agentConfigure.manager.snapshot` 输出各通道占用与截断原因。
- **账号级共享 LocalAgent `AIConfig`：** 同一账号下所有 LocalAgent 共用一份由 Runtime 管理的 `AIConfig`（`client.agentConfigure.sharedAIConfig`），无需为每个角色重复配置模型厂商。
- **Utopia 自主生活：** 经由 `RuntimeAgentService`（`EnableAutonomy`、`UpdateLocalAppAgentAutonomy`、`GetLocalAppAgentUtopiaSnapshot`），LocalAgent 可在每日令牌预算、单次后台输出上限（`maxBackgroundOutputTokens`）、免打扰时段与 `mode`（`'off' | 'low' | 'medium' | 'high'`）约束下自主运行生活节奏。

### 示例：列出已授权 Agent 并流式发起一轮对话

<<< ../../../examples/sdk/12-storage-and-agents.ts#agents-conversation

## 让伙伴参与应用内的工作 {#agent-work}

在清单中声明 `agent.work`。应用管理计划、文件和等待过程，并决定用户的任务何时完成。通过 `client.agentWork` 请求 `RuntimeAgentService` 执行一次有明确范围的模型任务。

1. 调用 `listReferences()`，让用户选择伙伴。用 `start` 发送提示词、标明来源的材料和工具定义。保留返回的 `executionId` 和当前会话的伙伴句柄。
2. 通过 `subscribe` 或 `get` 查看进度。进入 `waiting_tool` 后，用 `listToolCalls` 读取请求，检查用户授权，在应用内执行操作。先保存实际变更，再用 `submitToolResult` 返回结果。每次工具请求只提交一次结果。
3. 查看最终状态。若为 `succeeded`，读取 `outputText`。给用户显示“已保存”之前，还需确认简报确实保存在应用中。若伙伴正忙（`AGENT_BUSY`），保留用户输入，允许稍后再试。

只有发起工作的应用会话可以读取本次执行或提交工具结果。业务过程不会自动写入聊天记录或作为聊天记忆保存。用户更正或遗忘了本次工作用到的记忆时，依赖它的执行可能被取消。丢弃迟到的工具结果。会话失效或 Runtime 重启也会结束本次执行，是否发起新任务由应用决定。

对于 PC 工作区任务，Harness 等符合条件的应用声明 `agent.body.pc`，通过 `AgentSessionService` 接收任务、管理会话路由和请求操作授权。用户可为后续任务更换接收应用。如果只需调用其他应用的一项功能，请看[集成](/zh/runtime/integrations)。

## 在桌面应用中展示指定伙伴

以下接口需要配套开发版本的 Home、Runtime、SDK 与 Kit。接入前先确定需要发起展示、接收展示，还是配置正式作品。

- **发起展示**。具有 `agent.local` 的本机应用使用 `client.embodiment.request` 查询合格应用。织羽使用 Kit 的 `requestDesktopDisplay` 发起一次展示，确认前说明伙伴、接收应用、材料范围和可能替换的窗口。只有接收方确认可见后才显示成功。
- **接收展示**。应用声明 `agent.embodiment` 与 `embodiment_formats`，使用 `client.embodiment.receive` 查询分配、分段读取指定的 `body` 和 `motion`，准备成功后才激活并报告可见。撤权、替换或过期后立即停止读取和播放。只展示的应用不需要聊天和配置权限。详见[接入示例](/zh/avatar/)。
- **更换作品**。配置入口使用 `agent.configure`。Runtime 在 `AgentPresentationProfile` 中分别记录身体和关联动作的引用，并用 `workRevision` 标识整件作品的修订。更改动作时即使身体相同，也应按新的作品修订重载。恢复作品时保留声音、背景与播报偏好。

### 谁负责播放

普通回复提交时，Runtime 将自动播报关联到当时有效的展示实例。只有配置声音没有自动播报需求时，不会自动请求合成。展示应用须检查本次展示是否仍有效、是否可见及 `canPlay`，并用获准的 `voiceId` 读取本轮音频。快照和时序信息本身不会触发播放。

安静偏好按本机账号和伙伴保存。隐藏、本地静音和设备暂停只影响当前实例。切换应用或中断播放后，丢弃迟到的声音。用户手动朗读由发起界面负责，实时媒体由对应会话管理。

## Nimi Cognition V1（`nimi-cognition/`）

`nimi-cognition` 是独立 Go 模块，由 Runtime 在进程内通过 `cognition.NewV1Owner(dir)` 初始化。Cognition 不对外开放独立 RPC，任何 App 都不能绕过 Runtime 直接调用它；Runtime 负责权限校验与事务性发件箱投递，而长期记忆的权威写入只由 Cognition 提交。

### 双 SQLite 持久化布局

| 数据库文件 | 内部接口 | 持久化内容与特性 |
| --- | --- | --- |
| **`cognition-memory-v1.sqlite3`** | `owner.MemoryCore()` | 按 Agent 严格隔离的权威长期记忆记录、来源标记（`explicit` / `inferred` / `consolidated`）、生命周期状态（`current` / `superseded` / `conflicted`）、持久**遗忘屏障（Forget Barrier）**，以及可随时重建的 FTS 全文索引与向量索引。 |
| **`cognition-agent-source-v1.sqlite3`** | `owner.SourceBridge()` | 仅包含三张类型化 **Agent Source** 表，按 Agent 分区存储与 Runtime 快照绑定的语料片段（支持写入、查看、检索与删除）。 |

各伙伴的长期记忆彼此独立，绝不会自动汇总为跨伙伴共享知识。

### 记忆隔离与一致性保障

- **严格按 Agent 隔离：** 每个 LocalAgent 拥有独立逻辑记忆库；同一用户拥有的两个 Agent 无法互查记忆，平台也不会拼凑全局跨 Agent 用户画像。
- **非阻塞召回：** 索引重建或检索暂时不可用时，对话正常推进，既不阻塞用户发言，也不捏造兜底记忆。
- **入库敏感过滤：** Remember 管线在落盘前过滤常见凭据模式（密码、私钥、API 令牌）并尊重用户明确的 `do-not-remember` 指示。
- **原子更正与持久遗忘屏障：**
  - `correct` 以原子事务写入一条新的替代记录，并将原 `memoryId` 标记为 `superseded`。由于更正会生成新条目，事后遗忘旧 `memoryId` 并不会移除新建的替代记录。
  - `forget` 要求在用户确认后传入 `confirmed: true`，提交后会为对应记录写入持久 **Forget Barrier**，确保这些条目不会因进程重启、重试、索引重建或事件重放而复活。
  - Forget Barrier 仅阻断指定的记忆条目本身，不会删除原始聊天记录或修改 Realm 角色设定；若该事实仍出现在当前聊天窗口、其他未被遗忘的记忆条目或新的用户输入中，模型依然能看到它。
- **注销清理：** 触发 `ACCOUNT_DELETED` 时，该账号下所有 Agent 记忆数据一并清除。

### 使用 SDK 管理 Agent 记忆（需 `agent.configure` 权限）

持有 `agent.configure` 权限的 App 可通过 `client.agentConfigure.memory.{inspect, correct, forget, setEnabled, deleteAll}` 管理长期记忆（在 Nimi Center 与 Kit 中对应 `AgentCenterCognitionSection` 面板）。

默认示例应当**保持只读**——绝不要自动开启记忆、不要未经选择直接改动 `page.items[0]`，也不要硬编码 `confirmed: true`。启用开关、更正、遗忘与清空均应拆分为独立的按需操作，仅针对用户明确选中的目标 ID 执行；`forget` 与 `deleteAll` 必须在向用户展示影响范围并获得明确确认后再调用：

```ts
import type {
  NimiAppRuntimeClient,
  NimiLocalAppAgentHandle,
  NimiLocalAppAgentMemoryMutationResult,
  NimiLocalAppAgentMemoryProjection,
} from '@nimiplatform/sdk/app';

// 默认只读查询：不会修改任何记忆，也不会自动开启记忆开关。
export async function inspectAgentMemory(
  client: NimiAppRuntimeClient,
  agentHandle: NimiLocalAppAgentHandle,
  limit = 20,
  pageToken?: string,
): Promise<NimiLocalAppAgentMemoryProjection> {
  return client.agentConfigure.memory.inspect({
    agentHandle,
    limit,
    ...(pageToken ? { pageToken } : {}),
  });
}

// 显式开关：仅在用户主动切换记忆开关时调用。
export async function setAgentMemoryEnabled(
  client: NimiAppRuntimeClient,
  agentHandle: NimiLocalAppAgentHandle,
  enabled: boolean,
): Promise<NimiLocalAppAgentMemoryMutationResult> {
  return client.agentConfigure.memory.setEnabled({
    agentHandle,
    enabled,
  });
}

// 按需更正：仅操作用户选定的 memoryId。
// `correct` 会创建新的替代条目并将旧条目置为 `superseded`，
// 之后遗忘旧的 memoryId 不会移除这条新建的替代记录。
export async function correctAgentMemory(
  client: NimiAppRuntimeClient,
  agentHandle: NimiLocalAppAgentHandle,
  selectedMemoryId: string,
  correctedContent: string,
): Promise<NimiLocalAppAgentMemoryMutationResult> {
  return client.agentConfigure.memory.correct({
    agentHandle,
    memoryId: selectedMemoryId,
    correctedContent,
  });
}

// 按需遗忘：先向用户展示受影响的记录并在确认后再执行。
export async function forgetAgentMemory(
  client: NimiAppRuntimeClient,
  agentHandle: NimiLocalAppAgentHandle,
  selectedMemoryIds: readonly string[],
  userConfirmed: boolean,
): Promise<NimiLocalAppAgentMemoryMutationResult | undefined> {
  if (!userConfirmed || selectedMemoryIds.length === 0) return;
  return client.agentConfigure.memory.forget({
    agentHandle,
    memoryIds: selectedMemoryIds,
    confirmed: userConfirmed,
  });
}

// 按需清空：先明确说明不可逆影响并等待用户确认后再执行。
export async function clearAgentMemory(
  client: NimiAppRuntimeClient,
  agentHandle: NimiLocalAppAgentHandle,
  userConfirmed: boolean,
): Promise<NimiLocalAppAgentMemoryMutationResult | undefined> {
  if (!userConfirmed) return;
  return client.agentConfigure.memory.deleteAll({
    agentHandle,
    confirmed: userConfirmed,
  });
}
```

## 相关文档

- [平台 Agent 架构](/zh/platform/agents)
- [桌面端对话体验](/zh/desktop/conversations)
- [Avatar 总览](/zh/avatar/)
- [AI 内容风控与出站检查](/zh/runtime/ai-risk-control)

## Source Basis

- [`.nimi/spec/runtime/agent-service.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-service.authority.yaml)
- [`.nimi/spec/runtime/agent-life.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-life.authority.yaml)
- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`.nimi/spec/runtime/memory-world.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/memory-world.authority.yaml)
- [`.nimi/spec/cognition/memory.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/cognition/memory.authority.yaml)
- [`.nimi/spec/cognition/runtime-bridge.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/cognition/runtime-bridge.authority.yaml)
- [`nimi-cognition/README.md`](https://github.com/nimiplatform/nimi/blob/main/nimi-cognition/README.md)
- [`proto/runtime/v1/agent_service.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/agent_service.proto)
- [`proto/runtime/v1/agent_presentation.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/agent_presentation.proto)
- [`sdks/typescript/core/app/local-app-runtime-platform-configure.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-configure.ts)
- [`examples/sdk/12-storage-and-agents.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/12-storage-and-agents.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-agent-work.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-agent-work.ts)
- [`runtime/internal/services/runtimeagent/local_app_work.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/runtimeagent/local_app_work.go)
- [`runtime/internal/services/runtimeagent/local_app_work_memory_test.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/runtimeagent/local_app_work_memory_test.go)
- [`sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts)
- [`kit/features/avatar/src/desktop-display.ts`](https://github.com/nimiplatform/nimi/blob/main/kit/features/avatar/src/desktop-display.ts)
- [`apps/zhiyu/src/shell/avatar/avatar-launch-handoff.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/src/shell/avatar/avatar-launch-handoff.ts)

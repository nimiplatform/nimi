<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.p-appacc-002"],"sources":["runtime/internal/localappop/contract.go","sdks/typescript/core/app/local-app-runtime-platform.ts"]} -->

# Realm、角色与共同世界

给好友发消息，由 Realm 负责送达。和本机伙伴交谈，对话由电脑上的 Runtime 管理。先区分这两种场景，再决定应用从哪里读取和保存数据。

Realm 是外部私有服务，负责账号、社交关系、好友直聊及共享的角色和世界设定。应用要使用 `realm.data` 覆盖的数据操作时，在清单中声明该权限，通过 [SDK 客户端](/zh/sdk/realm-world-client)交给 Runtime 处理。应用无需持有原始令牌或直连 REST 接口。

## 账号社交直聊与 LocalAgent 对话的分界

Nimi 将人类之间的社交通信与 AI 伙伴对话放在两条完全隔离的通道上：

| 业务面 | 权威归属与存储 | 实时通道范围 |
| --- | --- | --- |
| **账号、好友与人类直聊** | **Realm**（人类 `DIRECT` 消息会话、好友关系、拉黑列表） | 由 Runtime 代理的受限 Realm 实时通道：仅涵盖 DirectChat 消息、输入状态、收件箱更新与在线状态（Presence）。 |
| **LocalAgent 对话** | **Runtime**（按 `conversationAnchorId` 标识的 `Conversation`）+ **Cognition**（按 Agent 隔离的长期记忆 V1） | 走 Runtime Agent 对话与实时流（`agent.local`），不会自动同步到 Realm 聊天线程或世界历史。 |

Realm 实时通道不向 App 开放通用的全站事件广播或任意通知流。

## 世界与角色创作生命周期

当前 Realm 中的世界与角色设定拆分为多类独立的类型化资源，而非打包成单一的巨型世界发布包。声明了 `realm.data` 的 App 通过 `client.realm.worldCore` 操作 `WorldCore`、`WorldCharacter`、`WorldEntity` 与 `WorldRelationship`，通过 `client.realm.personaCharacter` 管理归属账号的 `PersonaCharacter`（参见 [Realm 与世界客户端](/zh/sdk/realm-world-client)）：

| 资源类型 | 已准入的 App 操作 | 运行说明 |
| --- | --- | --- |
| **`WorldCore`** | `list`、`get`、`create`、`replace`、创建资格查询 | 世界核心设定与可见性（`private`、`unlisted`、`public`、`system`）。创建世界需要 Realm 管理员为账号**显式授予创建资格**；仅声明 `realm.data` 或已拥有其他世界均不足以替代，且 `create` 时 Realm 会再次权威校验。 |
| **`WorldCharacter`** | `list`、`get`、`create`、`replace` | 经 `client.realm.worldCore` 访问、归属特定世界的角色记录，与 `WorldCore` 各自独立更新，不捆绑跨对象事务。 |
| **`WorldEntity`** | `list`、`get`、`create` | 经 `client.realm.worldCore` 访问、挂接在目标世界下的结构化实体。 |
| **`WorldRelationship`** | `list`、`get` | 经 `client.realm.worldCore` 对 App 仅开放只读查询，不暴露由 App 发起的关系创建操作。 |
| **`PersonaCharacter`** | `listOwned`、`getOwned`、`create`、`replace`、`delete` | 经 `client.realm.personaCharacter` 访问的账号归属角色定义。创建时仍须传入非空 `worldId`；与 `WorldCharacter` 的核心区别在于归属个人账号且不绑定 `WorldEntity`。 |

### `WorldCore` 核心字段与 `baseContentHash` 乐观锁

一条 `WorldCore` 记录包含 `id`、`schemaVersion`、`contentRevision`、`contentHash`、`origin`、`visibility`、`lorebookDeclaration`、`core`、`createdAt`、`updatedAt` 以及可空的 `creatorId`。

通过 `replace` 更新已有 `WorldCore`、`WorldCharacter` 或 `PersonaCharacter` 时，必须传入编辑前读取到的 **`baseContentHash`**。Realm 只有在 `baseContentHash` 与当前存储的 `contentHash` 一致时才会写入，从而避免并发编辑彼此静默覆盖。替换成功后会直接推进 `contentRevision` 与 `contentHash`，不触发额外的目录发布流水线。

## OASIS：系统主世界

**OASIS** 是平台全局唯一的系统主世界（`system` 可见性），归属平台而非任何个人创作者。App 可通过 `client.realm.worldCore` 读取 OASIS 的世界核心设定与常驻角色。

在平台协议中，OASIS 不是单体 3D 大厅，而是支撑多世界拓扑的语义与交通枢纽：

- **星型中转模型**：如果任意两个创作者世界都建立点对点跳转规则，跨世界策略复杂度会迅速膨胀为 N × N；通过统一经由 OASIS 中转（`World A -> OASIS -> World B`），可将 N × N 条两两规则收敛为 N 条面向系统主世界的标准契约。
- **规范回退落点**：当参与者离开某个创作者世界或该世界不可达时，协议指定 OASIS 作为默认回退目标（如果 Realm 或 OASIS 本身不可用，客户端仍按失败即止原则显式报错，不会伪造本地会话）。
- **当前实现边界**：现阶段在 Nimi Home 中浏览世界详情仅读取 `WorldCore` 元数据，尚未启用实时的 `Transit` 跨世界跳转或自动会话迁移。

## 规划中的共享 `WorldState` 与 `WorldHistory`

`WorldState`（独立于 App 临时运行变量的持久化共享世界状态）与 `WorldHistory`（仅追加的已确认事实历史）属于规划中的独立协议契约，**当前没有公开的读写接口**。在规划设计中，任何状态写入都必须匹配显式的 App、Schema、影响类型与作用域授权，`REPLAY` 上下文在任何情况下都禁止写入共享状态或追加历史，私密对话与剧情日志也不会自动转为世界历史。

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/sdks/realm-consumer.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/realm-consumer.authority.yaml)
- [`.nimi/spec/runtime/realm-realtime.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/realm-realtime.authority.yaml)
- [`runtime/internal/localappop/contract.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/localappop/contract.go)
- [`sdks/typescript/core/app/local-app-runtime-platform.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform.ts)

<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.world-creator-app-operations","rule.nimi.sdks.realm-consumer.runtime-client-context"],"sources":["sdks/typescript/core/app/local-app-runtime-platform.ts","sdks/typescript/core/app/local-app-runtime-platform-world-creator.ts","sdks/typescript/core/app/local-app-runtime-platform-persona-character.ts","sdks/typescript/realm/index.ts","examples/integrations/standalone-runtime-realm.ts"]} -->

# 通过 Realm 编辑世界或角色

做世界编辑器时用 `client.realm.worldCore`，编辑用户自己的角色档案时用 `client.realm.personaCharacter`。多人同时编辑一条记录时，通过 `baseContentHash` 检查版本，避免覆盖别人的修改。

Realm 保存账号、世界、角色、实体及其关系。应用通过 Runtime 读写这些数据，无需接触 Realm 访问令牌或直接调用 `/api/...`。

## 跨端与桌面原生 `client.realm` 能力范围

- **跨端 `NimiAppRuntimeClient`（桌面端、网页端、Android）**：暴露 `client.realm.worldCore` 与 `client.realm.personaCharacter`。
- **桌面端原生 `NimiLocalAppClient`**：在此基础上补充 `client.realm.chat`（`list`）与 `client.realm.realtime`（`open`、`subscribe`、`ack`、`closeSubscription`、`closeChannel`）。

每一次调用都会依据 App 清单声明及当前用户的授权状态执行校验，权限配置见[存储与访问权限](/zh/build/storage-and-access)。

## 世界核心与创作者操作（`client.realm.worldCore`）

`client.realm.worldCore` 针对世界、世界角色、实体与关系提供强类型读写接口。对应的 DTO 模型均通过 `@nimiplatform/sdk/realm/generated` 中的 `RealmModel<Name>` 导出。

| 方法 | 签名 | 返回值 |
| --- | --- | --- |
| `getCreationEligibility` | `()` | `{ canCreateWorld: boolean }` |
| `list` | `(input?: { take?: number; visibility?: 'private' \| 'unlisted' \| 'public' \| 'system' })` | `readonly RealmModel<'WorldCoreDto'>[]` |
| `get` | `(worldId: string)` | `RealmModel<'WorldCoreDto'>` |
| `create` | `(input: RealmModel<'CreateWorldCoreDto'>)` | `RealmModel<'WorldCoreDto'>` |
| `replace` | `(worldId: string, input: RealmModel<'ReplaceWorldCoreDto'>)` | `RealmModel<'WorldCoreDto'>` |
| `listCharacters` | `(worldId: string, input?: { visibility?, afterId?, take? })` | `readonly RealmModel<'WorldCharacterCoreDto'>[]` |
| `getCharacter` | `(characterId: string)` | `RealmModel<'WorldCharacterCoreDto'>` |
| `createCharacter` | `(worldId: string, input: RealmModel<'CreateWorldCharacterCoreDto'>)` | `RealmModel<'WorldCharacterCoreDto'>` |
| `replaceCharacter` | `(characterId: string, input: RealmModel<'ReplaceWorldCharacterCoreDto'>)` | `RealmModel<'WorldCharacterCoreDto'>` |
| `listEntities` | `(worldId: string, input?: { kind?, afterId?, take? })` | `readonly RealmModel<'WorldEntityCoreDto'>[]` |
| `getEntity` | `(entityId: string)` | `RealmModel<'WorldEntityCoreDto'>` |
| `createEntity` | `(worldId: string, input: RealmModel<'CreateWorldEntityCoreDto'>)` | `RealmModel<'WorldEntityCoreDto'>` |
| `listRelationships` | `(worldId: string, input?: { entityId?, sourceEntityId?, targetEntityId?, type?, afterId?, take? })` | `readonly RealmModel<'WorldRelationshipCoreDto'>[]` |
| `getRelationship` | `(relationshipId: string)` | `RealmModel<'WorldRelationshipCoreDto'>` |

## 用户自有角色档案（`client.realm.personaCharacter`）

`client.realm.personaCharacter` 用于管理归属当前用户的角色档案（`schemaVersion: 'realm.persona-character-core/v1'`），支持游标分页与严格的字段及凭证清洁检查：

| 方法 | 签名 | 返回值 |
| --- | --- | --- |
| `listOwned` | `(input?: { worldId?: string; visibility?: 'private' \| 'unlisted' \| 'public'; afterId?: string; take?: number })` | `{ items: readonly NimiLocalAppPersonaCharacter[]; nextAfterId?: string }` |
| `getOwned` | `(personaCharacterId: string)` | `NimiLocalAppPersonaCharacter` |
| `create` | `(input: { worldId, visibility, origin, lorebookDeclaration, profile })` | `NimiLocalAppPersonaCharacter` |
| `replace` | `(input: { personaCharacterId, baseContentHash, worldId, visibility, origin, lorebookDeclaration, profile })` | `NimiLocalAppPersonaCharacter` |
| `delete` | `(personaCharacterId: string)` | `{ personaCharacterId: string; deleted: true }` |
| `toProfileInput` | `(profile: NimiLocalAppPersonaCharacterProfile)` | `NimiLocalAppPersonaCharacterProfileInput`（自动剔除服务端派生的 `profileHash` 与 `profileCoverage`，便于编辑后传入 `replace`） |

## 乐观并发（`baseContentHash`）、校验与大小限制

`worldCore` 与 `personaCharacter` 在 SDK 边界和 Realm 服务端共同执行严格约束：

- **基于 `baseContentHash` 的乐观并发**：调用 `replace`、`replaceCharacter` 或 `personaCharacter.replace` 时必须传入 `baseContentHash`——即最近一次通过 `get` / `getCharacter` / `getOwned` 读回的 64 位小写 SHA-256 `contentHash`。若期间记录已被其他端修改，Realm 会返回冲突错误而不会静默覆盖。
- **创建资格前置检查**：在展示“新建世界”入口前先调用 `await client.realm.worldCore.getCreationEligibility()` 读取 `canCreateWorld`。
- **可写可见性范围**：写入操作只允许 `'private'`、`'unlisted'` 或 `'public'`；`'system'` 级数据只读不可写。
- **服务端派生字段不可伪造**：`create` / `replace` 入参不得携带 `profileHash` 或 `profileCoverage`（SDK 输入校验会直接拦截；编辑已有档案前可直接调用 `client.realm.personaCharacter.toProfileInput(current.profile)` 清理派生字段）。`contentRevision`、`contentHash`、`sourceHash`、`profile.profileHash`、`profile.profileCoverage`、`validity` 与 `materializationReadiness` 均由 Realm 权威计算后随保存结果返回。
- **载荷与分页上限**：单次写入 JSON 上限为 2 MiB，读取上限为 1 MiB，`take` 分页范围为 1–500。任何资源引用或 URI 若夹带签名/凭证查询参数（如预签名 S3/GCS Token、API Key），都会被 Fail-Closed 拒绝。

### 示例：检查创建资格并基于 `baseContentHash` 更新世界

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function canCreateAndUpdateWorld(
  client: NimiAppRuntimeClient,
  worldId: string,
  nextTitle: string,
) {
  const { canCreateWorld } = await client.realm.worldCore.getCreationEligibility();
  const current = await client.realm.worldCore.get(worldId);

  if (current.visibility === 'system') {
    throw new Error('系统级世界为只读记录，不能直接替换。');
  }
  if (!current.lorebookDeclaration) {
    throw new Error('当前世界缺少 replace() 必需的 lorebookDeclaration。');
  }

  const updated = await client.realm.worldCore.replace(worldId, {
    baseContentHash: current.contentHash,
    visibility: current.visibility,
    origin: current.origin,
    lorebookDeclaration: current.lorebookDeclaration,
    core: {
      ...current.core,
      identity: {
        ...current.core.identity,
        name: nextTitle,
      },
    },
  });

  return { canCreateWorld, revision: updated.contentRevision, contentHash: updated.contentHash };
}
```

## 独立 Realm 客户端（`@nimiplatform/sdk/realm`）

在 Nimi App 外部——例如自行管理 Realm 鉴权会话的后端服务、数据迁移脚本或 CLI 工具——可使用 `@nimiplatform/sdk/realm` 导出的 `createRealm`。它按业务域提供方法分组（`REALM_AUTH_METHODS`、`REALM_ACCOUNT_METHODS`、`REALM_SOCIAL_METHODS`、`REALM_HUMAN_CHAT_METHODS`、`REALM_RESOURCE_METHODS`、`REALM_NOTIFICATION_METHODS`、`REALM_WORLD_CORE_METHODS`、`REALM_WORLD_PUBLIC_METHODS`）以及 `realm.me()` 等便捷封装：

<<< ../../../examples/integrations/standalone-runtime-realm.ts#realm-client

不要在普通 Nimi App 中导入 `@nimiplatform/sdk/realm` 来绕过 `shell.scope.client.realm`。历史子路径 `@nimiplatform/sdk/world` 已彻底退役，导入即报错。

## Source Basis

- [`.nimi/spec/sdks/realm-consumer.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/realm-consumer.authority.yaml)
- [`.nimi/spec/sdks/client-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/client-core.authority.yaml)
- [`.nimi/spec/runtime/protected-session.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/protected-session.authority.yaml)
- [`sdks/typescript/core/app/local-app-runtime-platform.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-world-creator.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-world-creator.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-persona-character.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-persona-character.ts)
- [`sdks/typescript/realm/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/realm/index.ts)
- [`sdks/typescript/realm/generated.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/realm/generated.ts)
- [`examples/integrations/standalone-runtime-realm.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/integrations/standalone-runtime-realm.ts)

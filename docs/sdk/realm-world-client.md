<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.world-creator-app-operations","rule.nimi.sdks.realm-consumer.runtime-client-context"],"sources":["sdks/typescript/core/app/local-app-runtime-platform.ts","sdks/typescript/core/app/local-app-runtime-platform-world-creator.ts","sdks/typescript/core/app/local-app-runtime-platform-persona-character.ts","sdks/typescript/realm/index.ts","examples/integrations/standalone-runtime-realm.ts"]} -->

# Edit a world or character through Realm

For a world editor use `client.realm.worldCore`. For a user’s own character profile use `client.realm.personaCharacter`. When two editors update the same record, check `baseContentHash` to avoid overwriting someone else’s changes.

Realm stores accounts, worlds, characters, entities and relationships. App requests go through Runtime, so your App works with typed records and never needs a Realm bearer token or a direct call to `/api/...`.

## Portable vs. Native App `client.realm` Surface

- **Portable `NimiAppRuntimeClient` (Desktop, Web, Android)**: exposes `client.realm.worldCore` and `client.realm.personaCharacter`.
- **Native Desktop `NimiLocalAppClient`**: additionally exposes `client.realm.chat` (`list`) and `client.realm.realtime` (`open`, `subscribe`, `ack`, `closeSubscription`, `closeChannel`).

Every call is validated against the App's manifest declarations and the signed-in user's granted access scopes (see [Storage & Access](/build/storage-and-access)).

## World Core & World Creator (`client.realm.worldCore`)

`client.realm.worldCore` provides strongly-typed reads and mutations over canonical worlds, world characters, entities, and relationships. All DTO types are exported through `RealmModel<Name>` from `@nimiplatform/sdk/realm/generated`.

| Method | Signature | Returns |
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

## Owned Persona Characters (`client.realm.personaCharacter`)

`client.realm.personaCharacter` manages user-owned character profiles (`schemaVersion: 'realm.persona-character-core/v1'`) with cursor pagination and strict schema/credential hygiene:

| Method | Signature | Returns |
| --- | --- | --- |
| `listOwned` | `(input?: { worldId?: string; visibility?: 'private' \| 'unlisted' \| 'public'; afterId?: string; take?: number })` | `{ items: readonly NimiLocalAppPersonaCharacter[]; nextAfterId?: string }` |
| `getOwned` | `(personaCharacterId: string)` | `NimiLocalAppPersonaCharacter` |
| `create` | `(input: { worldId, visibility, origin, lorebookDeclaration, profile })` | `NimiLocalAppPersonaCharacter` |
| `replace` | `(input: { personaCharacterId, baseContentHash, worldId, visibility, origin, lorebookDeclaration, profile })` | `NimiLocalAppPersonaCharacter` |
| `delete` | `(personaCharacterId: string)` | `{ personaCharacterId: string; deleted: true }` |
| `toProfileInput` | `(profile: NimiLocalAppPersonaCharacterProfile)` | `NimiLocalAppPersonaCharacterProfileInput` (strips server-computed `profileHash` and `profileCoverage` before editing/replacing) |

## Concurrency (`baseContentHash`), Validation & Size Bounds

Both `worldCore` and `personaCharacter` enforce strict client-side and server-side invariants:

- **Optimistic concurrency via `baseContentHash`**: `replace`, `replaceCharacter`, and `personaCharacter.replace` require `baseContentHash` — the exact 64-character lowercase SHA-256 hex string from the latest `contentHash` returned by `get` / `getCharacter` / `getOwned`. If the canonical record changed concurrently, Realm rejects the write with a conflict rather than silently clobbering state.
- **Creation eligibility check**: Check `await client.realm.worldCore.getCreationEligibility()` before showing world-creation controls (`canCreateWorld`).
- **Writable visibility**: Writes accept `'private'`, `'unlisted'`, or `'public'`. `'system'` records are read-only.
- **Server-computed fields**: Never pass `profileHash` or `profileCoverage` in `create` / `replace` inputs (SDK input validation rejects them; use `client.realm.personaCharacter.toProfileInput(current.profile)` to strip them cleanly before editing). Realm computes `contentRevision`, `contentHash`, `sourceHash`, `profile.profileHash`, `profile.profileCoverage`, `validity`, and `materializationReadiness` authoritatively on every save.
- **Payload and list bounds**: Writes are capped at 2 MiB JSON, reads at 1 MiB JSON, and `take` pagination at 1–500 items. Resource references and URIs carrying credential query parameters (such as signed S3/GCS tokens or API keys) are rejected fail-closed.

### Example: Eligibility Check & Optimistic World Update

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
    throw new Error('System worlds are read-only and cannot be replaced.');
  }
  if (!current.lorebookDeclaration) {
    throw new Error('World is missing a lorebookDeclaration required by replace().');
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

## Standalone Realm Client (`@nimiplatform/sdk/realm`)

Outside Nimi Apps — for authorized backend services, migration scripts, or CLIs that manage their own Realm authentication — use `createRealm` from `@nimiplatform/sdk/realm`. It exposes typed module groups (`REALM_AUTH_METHODS`, `REALM_ACCOUNT_METHODS`, `REALM_SOCIAL_METHODS`, `REALM_HUMAN_CHAT_METHODS`, `REALM_RESOURCE_METHODS`, `REALM_NOTIFICATION_METHODS`, `REALM_WORLD_CORE_METHODS`, `REALM_WORLD_PUBLIC_METHODS`) and convenience helpers like `realm.me()`:

<<< ../../examples/integrations/standalone-runtime-realm.ts#realm-client

Do not use `@nimiplatform/sdk/realm` inside an ordinary Nimi App to bypass `shell.scope.client.realm`. The historical `@nimiplatform/sdk/world` subpath is retired and fails closed on import.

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

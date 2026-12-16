<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.p-appacc-002"],"sources":["runtime/internal/localappop/contract.go","sdks/typescript/core/app/local-app-runtime-platform.ts"]} -->

# Realm, characters and shared worlds

When someone sends a friend a message, Realm handles delivery. When they talk to a companion, the conversation belongs to Runtime on their PC. Choose the right path before you decide where to read or store data.

Realm is a private external service for accounts, social relationships, human messaging and shared character and world definitions. Declare `realm.data` for the covered Realm data operations and use the [SDK client](/sdk/realm-world-client) through Runtime. Apps do not need raw bearer tokens or direct REST access.

## Social Graph and Direct Chat vs. LocalAgent Conversation

Nimi keeps human social communication and AI companion dialogue on strictly separate planes:

| Surface | Authority & Storage | Real-Time Scope |
| --- | --- | --- |
| **Account, Friends & Human Direct Chat** | **Realm** (`DIRECT` human message threads, friendship graph, block lists) | Scoped Realm realtime channel mediated by Runtime: DirectChat messages, typing indicators, inbox updates, and Presence. |
| **LocalAgent Conversation** | **Runtime** (`Conversation` keyed by `conversationAnchorId`) + **Cognition** (isolated per-Agent Memory V1) | Runtime Agent conversation & realtime streams (`agent.local`); never written automatically to Realm threads or world history. |

Generic world-wide event broadcasts and arbitrary notification streams are not exposed to Apps through Realm realtime channels.

## World and Character Authoring Lifecycle

Active world and character data in Realm is maintained as discrete typed resources rather than bundled into monolithic world releases. Apps declaring `realm.data` access `WorldCore`, `WorldCharacter`, `WorldEntity`, and `WorldRelationship` through `client.realm.worldCore`, and account-owned `PersonaCharacter` records through `client.realm.personaCharacter` (see [Realm & World Client](/sdk/realm-world-client)):

| Resource | Admitted App Operations | Operational Notes |
| --- | --- | --- |
| **`WorldCore`** | `list`, `get`, `create`, `replace`, creation eligibility read | Core world definition and visibility (`private`, `unlisted`, `public`, `system`). Creating a world requires an explicit **Realm administrator grant** on the account; declaring `realm.data` or owning existing worlds is not sufficient, and Realm re-checks eligibility on `create`. |
| **`WorldCharacter`** | `list`, `get`, `create`, `replace` | World-scoped characters accessed via `client.realm.worldCore`, bound to a specific world and updated independently of `WorldCore`. |
| **`WorldEntity`** | `list`, `get`, `create` | Structured entities accessed via `client.realm.worldCore` and attached to a target world. |
| **`WorldRelationship`** | `list`, `get` | Read-only for Apps via `client.realm.worldCore`; App-initiated relationship creation is not exposed. |
| **`PersonaCharacter`** | `listOwned`, `getOwned`, `create`, `replace`, `delete` | Account-owned character definitions accessed via `client.realm.personaCharacter`. Still requires a non-empty `worldId`; unlike `WorldCharacter`, it is owned by the user account and has no `WorldEntity` binding. |

### `WorldCore` Fields and Optimistic Concurrency (`baseContentHash`)

A `WorldCore` record carries `id`, `schemaVersion`, `contentRevision`, `contentHash`, `origin`, `visibility`, `lorebookDeclaration`, `core`, `createdAt`, `updatedAt`, and nullable `creatorId`.

When updating an existing `WorldCore`, `WorldCharacter`, or `PersonaCharacter` with `replace`, pass the **`baseContentHash`** from the version you loaded. Realm verifies that `baseContentHash` matches the stored `contentHash` before applying the update, preventing concurrent editors from silently overwriting each other. Replacing a record updates `contentRevision` and `contentHash` in place without a separate catalog publish pipeline.

## OASIS: System Main World

**OASIS** is the platform's unique system main world (`system` visibility), owned by the platform rather than any third-party creator. Its `WorldCore` and resident character definitions are readable through `client.realm.worldCore`.

In the platform protocol, OASIS anchors multi-world topology as a semantic hub-and-spoke contract instead of a monolithic 3D lobby:

- **Hub-and-spoke routing**: Rather than requiring N × N pairwise peering policies across every pair of creator worlds, cross-world transit is modeled through OASIS (`World A -> OASIS -> World B`), reducing N × N rules to N standardized contracts with the system main world.
- **Canonical fallback return**: When a participant leaves a creator world or a creator world becomes unavailable, OASIS is the designated fallback return target (if Realm or OASIS itself is unreachable, clients fail closed and report unavailability).
- **Current boundary**: Today, browsing worlds in Nimi Home reads `WorldCore` metadata; live `Transit` world-hopping and automatic session migration are not yet active.

## Planned Shared `WorldState` and `WorldHistory`

`WorldState` (persistent shared world state separate from ephemeral App runtime variables) and `WorldHistory` (append-only admitted factual events) are planned standalone protocol contracts with **no active public read/write APIs today**. Under the planned design, mutations require explicit authorization matching app, schema, effect, and scope, `REPLAY` contexts can never mutate shared state or append history, and private conversation or story logs never become world history automatically.

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/sdks/realm-consumer.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/realm-consumer.authority.yaml)
- [`.nimi/spec/runtime/realm-realtime.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/realm-realtime.authority.yaml)
- [`runtime/internal/localappop/contract.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/localappop/contract.go)
- [`sdks/typescript/core/app/local-app-runtime-platform.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform.ts)

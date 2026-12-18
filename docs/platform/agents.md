<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.p-appacc-002"],"sources":["runtime/internal/localappop/contract.go","sdks/typescript/core/app/local-app-runtime-platform-conversation.ts","sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts"]} -->

# Bring a companion into your app

A companion can pick up a conversation in a different app or help prepare a document. Those tasks need different access. To continue the chat, open its conversation. For a document task, supply the relevant material and tools through `agent.work`. The app keeps the result and does not gain access to the chat transcript.

- A **character** (`PersonaCharacter` or `WorldCharacter`) has a profile and source in Realm.
- A **LocalAgent** is the companion that Runtime creates on the user’s PC from a verified Realm source. Runtime manages its actions, conversation and activity. Cognition keeps its long-term memory separate from other companions.

## Choosing the right abstraction

| Need | Abstraction / Plane | `app_access` & SDK Surface |
| --- | --- | --- |
| Call a model directly (text, image, audio, OCR) | **AI Capability** | `runtime.consume` → `client.ai.*` |
| Continue an existing companion's chat | **LocalAgent Conversation** | `agent.local` → `client.agents`, `client.conversation` |
| Delegate a bounded task to a companion using App tools | **Agent Work** | `agent.work` → `client.agentWork` |
| Call another App's or MCP service's operations | **Integration** | `integration.consume` / `integration.provide` → `client.integration` |
| Let a companion drive an App-scoped body | **App Body** | `agent.body.app` |
| Act as a replaceable PC workspace body (e.g. Harness) | **PC Body** | `agent.body.pc` |
| Inspect/edit isolated per-Agent long-term memory | **Cognition** (on PC Runtime) | `agent.configure` → `client.agentConfigure` |
| Author canonical character profiles & worlds | **Realm** | `realm.data` → `client.realm.{worldCore,personaCharacter}` |

[Compare app permissions](/reference/app-access) or [see a handoff from the user’s side](/desktop/conversations).

## Conversation Anchor

Every `LocalAgent` maintains a single durable **Conversation** owned by Runtime, referenced by a `conversationAnchorId`.

- **Purpose**: Links an App surface to the companion's ongoing dialogue so committed turns stay continuous whether you talk in Nimi Home, Zhiyu, or another authorized chat App.
- **Not a credential**: Knowing a `conversationAnchorId` grants no access on its own. Runtime validates the caller's active protected App session, account identity, and declared `app_access` scopes on every call.
- **Committed truth only**: Unsent drafts, partial streamed tokens after an interruption, and UI scroll positions stay local to the calling window and never alter committed Conversation history.

## Cross-Surface Continuity and Session-Scoped Handles

Continuity across surfaces comes from Runtime owning the Conversation state—not from windows syncing state directly with one another.

When an App enumerates authorized companions via `client.agents`, Runtime mints an opaque, **session-scoped `agentHandle`** (`agent_ref_...`) bound to that specific App session and session generation:

- **Session-scoped strictly**: An `agentHandle` issued to one App (for example, Desktop Home or Zhiyu) is **never valid as operational authority inside another App's session**.
- **Cross-app display**. The sender requests a display using its own handle. Runtime binds the target to the selected receiver. The receiver reads [display material](/avatar/) through its own session. Conversation access requires a separate grant.
- **Reconnect behavior**: After a session rotation or network drop, an App must request fresh handles from Runtime rather than replaying cached handles or raw `agentId` values.
- **Surface-local state**: Window layout, rendering contexts, local media playback controls, and composer drafts remain private to each surface.

## Cross-World Identity

A Character's identity and ownership remain anchored in **Realm** regardless of which world or App a user visits:

- Worlds and Apps apply their own local scene rules and admission policies, but they cannot forge a Character's identity or overwrite its canonical Realm definition outside explicit owner-authorized operations.
- Per-Agent long-term memory remains strictly isolated inside **Cognition** on the user's PC Runtime and is never automatically published to Realm or leaked between different Agents.
- App-authored instructions, custom skills, and task artifacts belong to dedicated App or work contracts (`agent.work`, `agent.body.pc`) rather than being merged into a Character's core identity.

## Participation Scopes

Apps declare only the narrow `app_access` domains they need in `nimi.app.yaml`. Runtime revalidates these domains on every RPC:

| Scope Domain | What It Permits | Key Boundary |
| --- | --- | --- |
| `agent.acquire` | List available Character sources and connect/acquire a source into a `LocalAgent` (`character-source.list`, `character-source.connect`). | Does not grant conversation or configuration access by itself. |
| `agent.local` | List authorized Agents, read introductions, open and send/interrupt Conversation turns, upload/read conversation attachments and voice, use Agent Realtime, subscribe to Embodiment events, and interact with Agent sessions. | Withholds private Cognition memory management, shared `AIConfig` mutation, system prompts, and provider credentials. |
| `agent.embodiment` | Receive the selected work, display signals and eligible audio on desktop. | No conversation, configuration or unrelated asset access. |
| `agent.configure` | Inspect and update shared `LocalAgent` `AIConfig`, autonomy settings, conversation context, presentation commits, and Cognition long-term memory (`inspect`, `correct`, `forget`, `setEnabled`, `deleteAll`). | Separate from machine-wide Loadouts, which remain governed by Home and Runtime. |
| `agent.work` | Start, inspect, cancel, subscribe to, and submit tool results for scoped `LocalAgent` work runs (`client.agentWork`). | App owns its business workflow; work tool calls stay isolated from ordinary chat history. |
| `agent.body.pc` | Register and operate as a replaceable PC workspace execution body (register, heartbeat, outbox subscribe/ack, side-effect authorization, step stream, status reporting)—used by Apps such as **Harness**. | Requires an installable desktop carrier (`native` or `managed-web`) if `accepts_pc_work_handoff: true` is declared. |

Additional specialized scopes—`agent.body.app` (App-scoped body), `agent.utopia.read` / `agent.utopia.manage` (autonomous habitat), plus supplemental `agent.session.manage` and `agent.companion` modifiers on `agent.local`—are documented in the complete [App Access Reference](/reference/app-access).

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`.nimi/spec/runtime/agent-service.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-service.authority.yaml)
- [`.nimi/spec/runtime/memory-world.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/memory-world.authority.yaml)
- [`runtime/internal/localappop/contract.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/localappop/contract.go)
- [`sdks/typescript/core/app/local-app-runtime-platform-conversation.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-conversation.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts)

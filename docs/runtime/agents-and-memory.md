# LocalAgents, Presentation & Cognition Memory

Suppose a user asks a writing App to prepare a brief. Their Agent can recall an approved project name and work with the App’s tools while leaving the private chat history alone. To continue an existing chat, open the Agent’s Conversation instead.

| User goal | App interface | What carries over |
| --- | --- | --- |
| Continue talking with a companion | `client.conversation` | The same committed Conversation in Apps with chat access |
| Complete a task inside your App | [`client.agentWork`](#agent-work) | The selected Agent’s identity, model policy and permitted memory |
| Show the companion on the desktop | `client.embodiment` | Selected work, display signals and authorized audio |
| Show progress in another App | [`client.activity`](/runtime/integrations#activity) | The fields you choose to publish |

Runtime runs each LocalAgent and builds the context for each turn. Cognition manages long-term memory and the Agent Source index inside the Runtime process.

```text
  Authorized Apps (Zhiyu, Avatar, Harness, NimiUtopia, 3rd-party Apps)
        |  @nimiplatform/sdk (client.agents / conversation / agentWork /
        |                     embodiment / agentConfigure.memory)
        v
  +-------------------------------------------------------------------+
  |  Runtime (RuntimeAgentService + AgentSessionService)              |
  |  - LocalAgent identity, handles, AppAccess & shared AIConfig      |
  |  - Brain context lanes, Conversation anchors, autonomous life     |
  |  - agent.work tool executions & Presentation metadata stream      |
  +--------------------------------+----------------------------------+
                                   |  In-process typed Runtime-Bridge
                                   v
  +-------------------------------------------------------------------+
  |  Nimi Cognition V1 (nimi-cognition — cognition.NewV1Owner(dir))   |
  |  1. cognition-memory-v1.sqlite3        (Per-Agent Memory Bank +   |
  |                                         FTS/vector indexes +      |
  |                                         Forget Barrier)           |
  |  2. cognition-agent-source-v1.sqlite3  (Snapshot-bound typed      |
  |                                         Agent Source corpus)      |
  +-------------------------------------------------------------------+
```

## Continue a conversation

- **Single Persistent Conversation per LocalAgent:** Each LocalAgent has one persistent conversation anchor (`conversationAnchorId`) shared across authorized Apps, so opening a chat in Zhiyu or another companion App continues the same thread. Agent handles (`agentHandle`) are peer-scoped opaque handles—Apps never manipulate raw internal Agent IDs across trust boundaries.
- **Deterministic Context Lanes:** On each turn, Runtime composes bounded prompt lanes (such as `runtime_policy`, `source_identity`, `source_behavior`, `world_context`, `relationship_context`, `canonical_memory`, `cognition_source`, `conversation_summary`, `conversation_history`, `app_work`, `life_context`, and `current_user_turn`) and reports lane usage and truncation reasons through `agentConfigure.manager.snapshot`.
- **Shared LocalAgent `AIConfig`:** All LocalAgents under one Account share a single Runtime-owned AI configuration (`client.agentConfigure.sharedAIConfig`), avoiding per-character duplicate provider setup.
- **Autonomous life**. Runtime schedules activities within the daily token budget, `maxBackgroundOutputTokens`, quiet hours and the chosen `mode`. Closing or uninstalling Utopia leaves the companion’s routine active. Authorized native Apps can read the current space and shared activities with `client.lifeSpace.snapshot()`. Preview without writing. After confirmation, send the original revision and the requested change with `client.lifeSpace.update()`. If the revision conflicts, refresh and ask the user to confirm the new preview.

### Example: listing authorized Agents and streaming a conversation turn

<<< ../../examples/sdk/12-storage-and-agents.ts#agents-conversation

## Invite an Agent to work in your App {#agent-work}

Declare `agent.work` for this path. Your App owns the plan, files, waiting periods and definition of success. Use `client.agentWork` for a bounded model execution with `RuntimeAgentService`.

1. Call `listReferences()` and let the user select an Agent. Submit the prompt, source material and tools with `start`. Keep the returned `executionId` with this session’s Agent handle.
2. Use `subscribe` or `get` to show progress. At `waiting_tool` inspect `listToolCalls`, check the user’s authorization and perform the requested action in your App. Record any change before reporting its result with `submitToolResult`. Submit each tool result once.
3. Read the final state. At `succeeded` inspect `outputText` and verify that your App actually saved the brief before showing it as saved. If the Agent is busy (`AGENT_BUSY`), preserve the user’s request and offer a later attempt.

Only the initiating App session can read the execution or supply its tool results. Work does not automatically enter the chat or its memory history. If the user changes or forgets recalled memory, an execution relying on it can be canceled. Discard late tool results. Losing the session or restarting Runtime also ends the execution. Your App decides whether to start a new task.

For PC workspace tasks, an eligible receiver such as Harness declares `agent.body.pc` and uses `AgentSessionService` for handoff, session routing and approval of actions. The user can select a different receiver for future tasks. For a call to another App’s operation, see [Integrations](/runtime/integrations).

## Show a selected partner on the desktop

These interfaces require matching development builds of Home, Runtime, SDK and Kit. Choose the role your app needs.

- **Request a display.** A local app with `agent.local` can list eligible receivers through `client.embodiment.request`. Use Kit’s `requestDesktopDisplay` for a one-time choice. Show the recipient, partner, materials and replacement effects before consent. Only a visible acknowledgement confirms that the partner appeared.
- **Receive a display.** Declare `agent.embodiment` and `embodiment_formats`. Poll `client.embodiment.receive`, read the assigned `body` and `motion` in chunks, then activate and acknowledge visibility. Stop reading and playing when the assignment expires or is replaced or revoked. A display-only app needs no chat or configuration access. See the [receiver example](/avatar/).
- **Change a work.** Configuration requires `agent.configure`. Runtime records body and motion references separately in `AgentPresentationProfile`. Use `workRevision` to reload the whole work when only the motion changes. Restoring a previous work preserves the voice, background and automatic playback settings.

### Who plays speech

Runtime binds automatic speech to the eligible display when an ordinary reply commits. Choosing a voice alone does not request synthesis. A receiver checks the current assignment, visibility and `canPlay` before reading this turn’s audio with the granted `voiceId`. A snapshot or timing event alone never starts playback.

Quiet follows the account and partner on this computer. Hiding, local mute and device pause affect one instance. Discard late audio after a switch or interruption. Manual read-aloud belongs to the initiating view, and live media stays with the call.

## Nimi Cognition V1 (`nimi-cognition/`)

`nimi-cognition` is a standalone Go module embedded in-process by Runtime via `cognition.NewV1Owner(dir)`. It is never directly callable by Apps or external RPCs; Runtime validates permissions first and dispatches committed turn events through a transactional outbox.

### Dual SQLite storage layout

| Database File | Owner API | Durable Contents & Guarantees |
| --- | --- | --- |
| **`cognition-memory-v1.sqlite3`** | `owner.MemoryCore()` | Canonical per-Agent long-term Memory records, provenance (`explicit`, `inferred`, `consolidated`), lifecycle (`current`, `superseded`, `conflicted`), durable **Forget Barriers**, plus rebuildable FTS and vector derived search indexes. |
| **`cognition-agent-source-v1.sqlite3`** | `owner.SourceBridge()` | Three typed tables storing snapshot-bound **Agent Source** units (ingest, inspect, search, delete) partitioned per Agent for grounded context recall. |

Agent memories stay scoped per Agent and are never auto-promoted into shared cross-Agent knowledge.

### Memory guarantees and boundaries

- **Strict Per-Agent Isolation:** Each LocalAgent has its own logical memory bank; two Agents owned by the same user cannot read each other's memories, and Nimi never builds an ambient account-wide profile.
- **Non-Blocking Recall:** If FTS/vector indexes are rebuilding or retrieval is temporarily unavailable, Runtime proceeds with the conversation turn without blocking dialogue or fabricating fallback memories.
- **Intake Filtering:** The Remember pipeline filters common credential patterns (passwords, private keys, API tokens) and honors explicit `do-not-remember` cues before committing.
- **Atomic Correction & Durable Forget Barriers:**
  - `correct` atomically creates a new superseding memory record and marks that exact prior `memoryId` as `superseded`. Because `correct` writes a new replacement entry, forgetting the old `memoryId` afterward does not remove the newly created replacement record.
  - `forget` requires `confirmed: true` and writes a durable **Forget Barrier** so those exact records cannot return to active recall across restarts, retries, index rebuilds, or outbox replays.
  - A Forget Barrier blocks only the specified memory records—it does not erase raw conversation transcripts or Realm character definitions, and cannot stop a model from seeing the fact if it still appears in the current chat window, another memory entry, or new user input.
- **Account Deletion Cleanup:** `ACCOUNT_DELETED` removes all associated per-Agent memory data under that Account.

### Managing Agent memory via the SDK (`agent.configure`)

Apps holding `agent.configure` manage long-term memory through `client.agentConfigure.memory.{inspect, correct, forget, setEnabled, deleteAll}` (surfaced visually in Nimi Center / Kit's `AgentCenterCognitionSection`).

Keep default inspection **read-only**—never auto-enable memory, never mutate arbitrary list items such as `page.items[0]`, and never hardcode `confirmed: true`. Every mutation should be a separate user-initiated action operating on user-selected memory IDs, with destructive operations (`forget` and `deleteAll`) gated behind an explicit confirmation after displaying the impact:

```ts
import type {
  NimiAppRuntimeClient,
  NimiLocalAppAgentHandle,
  NimiLocalAppAgentMemoryMutationResult,
  NimiLocalAppAgentMemoryProjection,
} from '@nimiplatform/sdk/app';

// Default read-only inspection: never mutates memory state or auto-enables memory.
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

// Opt-in toggle: call only when the user explicitly turns memory on or off.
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

// Opt-in correction: operate only on a memoryId selected by the user.
// `correct` creates a new superseding entry and marks the prior memoryId as `superseded`;
// forgetting the old memoryId later does NOT remove the replacement entry.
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

// Opt-in forget: show which entries will be blocked and require explicit user confirmation first.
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

// Opt-in full wipe: show the irreversible impact and require explicit user confirmation first.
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

## Related documentation

- [Platform Agents Architecture](/platform/agents)
- [Desktop Conversations](/desktop/conversations)
- [Avatar Overview](/avatar/)
- [AI Risk Control & Outbound Content Checks](/runtime/ai-risk-control)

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

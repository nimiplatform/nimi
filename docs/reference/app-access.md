<!-- nimi-docs: {"authority":["definition.nimi.platform.core-protocol.app-operation-contract","rule.nimi.platform.core-protocol.p-proto-021","rule.nimi.platform.app-ecosystem.p-appacc-001","rule.nimi.platform.app-ecosystem.p-appacc-002","rule.nimi.runtime.security-core.r087"],"sources":["runtime/internal/appaccess/declaration.go","runtime/internal/localappop/contract.go","runtime/internal/services/app/local_app_session_kernel.go","app-tools/lib/app-access-declaration.mjs"]} -->

# Declare App access in `nimi.app.yaml`

Choose the smallest set of `app_access` domains for the actions your App performs. A notes App can save a private draft with base operations. To summarize that draft, add `runtime.consume` and declare a [text slot](/reference/capabilities). To publish a review reminder, add `app.activity`.

Home displays the requirements. Runtime checks the active declaration, verified App identity and current session on each operation. A missing domain returns `LOCAL_APP_OPERATION_UNAVAILABLE`. Update the manifest and registration before trying again.

[Remote access](/runtime/account-and-session) and [Integration permissions](/runtime/integrations) have additional requirements. For example, a remote App with `integration.consume` needs both PC approval for its source and permission for the specific target and operation.

## Base operations (no declaration required)

Ten App-private storage operations belong to the **base** authority class and are available to any authenticated App session even when `app_access: []`:

- **App-private JSON storage (3 ops)**: `runtime.app-storage.json.{read,write,remove}`
- **App-private binary asset storage (7 ops)**: `runtime.app-storage.asset.{stat,list,write,read,remove,move,reveal}` *(note: `reveal` is desktop-only and excluded from the portable remote client subset)*

## Supported `app_access` domains (18 domains)

Runtime supports **16 operation-owning domains** plus **2 supplemental scope-widening domains** (`agent.session.manage` and `agent.companion`) that widen `agent.local` session or companion visibility without granting built-in privilege:

| Domain | Remote Admission Tier | Ops in Runtime | Covered Capabilities |
| --- | :---: | :---: | --- |
| `runtime.consume` | **Tier-1** | 32 | AI text turn streaming (`text-turn.stream`), `scenario.execute`, `scenario-job.*`, AI artifacts (`read`, `upload`, `upload-stream`, `adopt-to-app-storage`), `voice-assets.{list,delete}`, AI realtime sessions, video sessions, visual sessions, and App `ai-config.*` (`get`, `overwrite`, `options.list`, `seed-from-account-default`, `slot.delete`). |
| `realm.data` | **Tier-1** | 25 | `WorldCore` (`list`, `get`, `create`, `replace`, creation eligibility), `WorldCharacter` (`list`, `get`, `create`, `replace`), `WorldEntity` (`list`, `get`, `create`), `WorldRelationship` (`list`, `get`), `PersonaCharacter` (`list-owned`, `get-owned`, `create`, `replace`, `delete`), Realm chat list, and scoped Realm realtime channel (`open`, `subscribe`, `ack`, `close`). |
| `app.activity` | **Tier-1** | 7 | Home activity/todo cards (`put`, `list`, `subscribe`, `mark-read`, `open`) and open-request handoff (`open-request.subscribe`, `open-request.complete`). |
| `remote.tunnel` | **Tier-2** | 3 | PC App Tunnel operations (`tunnel.serve`, `tunnel.status.get`, `tunnel.wake.request`). Required whenever `remote_access.mode: pc-app-tunnel`. |
| `agent.acquire` | **Tier-2** | 2 | Character source discovery and acquisition (`character-source.list`, `character-source.connect`). |
| `agent.local` | **Tier-2** | 31 | LocalAgent references and introductions, Conversation lifecycle (`open`, `turn.send`, `turn.interrupt`, `events.subscribe`, `snapshot.get`, `message.read`, `follow-up.cancel`, `attachment.upload`, `artifact.read`, `voice.transcribe`, `voice.render`), Agent Realtime (`open`, `input.append`, `events.subscribe`, `status.get`, `output.interrupt`, `close`), Embodiment (`snapshot.get`, `events.subscribe`) and local desktop display requests, and Agent session operations (`route-submit`, `split-redirect`, `get`, `list`, `update`, `delete`, `overview.watch`, `brain-events.subscribe`, `brain-turn.stop`). |
| `agent.embodiment` | Desktop only | 1 | Receive an [assigned display](/avatar/), selected work and authorized audio via `client.embodiment.receive`. Requires `embodiment_formats`. |
| `agent.session.manage` | **Tier-2** | *(modifier)* | Supplemental scope widening non-privileged `AgentSessionService` visibility on operations admitted under `agent.local`. |
| `agent.companion` | **Tier-2** | *(modifier)* | Supplemental scope widening companion routing behavior on operations admitted under `agent.local`. |
| `agent.configure` | **Tier-2** | 14 | Agent manager snapshot, shared LocalAgent `ai-config.*`, autonomy snapshot/update, conversation-context update, presentation snapshot/commit, and Cognition long-term memory management (`inspect`, `correct`, `forget`, `switch`, `delete`). |
| `agent.work` | **Tier-2** | 8 | Scoped LocalAgent work runs (`reference.list`, `start`, `get`, `status.get`, `tool-calls.list`, `tool-result.submit`, `cancel`, `events.subscribe`). |
| `agent.body.pc` | **Tier-2** | 8 | Replaceable PC workspace body lifecycle (`register`, `heartbeat`, `unregister`, `outbox.subscribe`, `outbox.ack`, `side-effect.authorize`, `step.stream`, `projection.report`). Required for `accepts_pc_work_handoff: true`. |
| `agent.body.app` | **Tier-2** | 8 | Replaceable App-scoped body lifecycle (same 8 operations scoped to an App body). |
| `agent.life.read` | Desktop only | 1 | Read the current life space with `client.lifeSpace.snapshot()` in a native App. |
| `agent.life.manage` | Desktop only | 1 | Change life space settings with `client.lifeSpace.update()` in a native App. This grant alone does not allow reading snapshots. |
| `integration.consume` | **Tier-2** | 7 | Discover and invoke integrations (`catalog.list`, `connection.list`, `call.invoke`, `call.get`, `call.list`, `call.cancel`). `snapshots.subscribe` is available to eligible remote consumers. |
| `integration.provide` | **Tier-2** | 4 | Serve operations while the local PC host session is active (`provider.register`, `provider.unregister`, `provider.poll`, `provider.complete`). |
| `integration.manage` | **Tier-2** | 8 | Desktop Home only. Manage connections, permissions and setup (`management.get`, `connection.put`, `connection.remove`, `permission.set`, `connection.setup.*`). |

## Remote admission tiers (Tier-1 vs. Tier-2) {#remote-tiers}

Remote Web and Android clients authenticate through Realm and are admitted according to their source role and declared `app_access` domains:

| Tier | Eligible Sources & Scopes | Approval & Binding Behavior |
| --- | --- | --- |
| **Tier-1 (Automatic admission)** | Ordinary `app` sources whose `app_access` stays strictly within `{runtime.consume, realm.data, app.activity}` | Admitted automatically once the account's primary PC binding matches, the user completes interactive sign-in consent, the source is not paused on PC, and direct WebRTC succeeds. |
| **Tier-2 (PC Home confirmation)** | `official_manager` (`/account/runtime`), any source declaring `remote.tunnel`, or any source requesting an `app_access` domain outside Tier-1 (`agent.*`, `integration.*`) | Pauses in SDK/App Shell stage `'awaiting-pc-approval'` (Realm wire status `awaiting_pc_approval`) until the user explicitly confirms the source once in PC **Nimi Home → Connections & Access** (`ConfirmRemoteSource`). Reconnects reuse active approval; material source or scope revisions require fresh confirmation. For `remote.tunnel`, confirmation binds strictly to one installed target `launch_selector` and its declared `remote_access.routes`. |

## Handle access errors

- **Item syntax**: Each entry in `app_access` must be a unique, non-empty, trimmed UTF-8 string up to 128 bytes (`runtime/internal/appaccess/declaration.go`). Duplicate or malformed items fail validation immediately.
- **Forward-compatible inert items**: Unknown domain strings are preserved in the raw declaration without activating any Runtime operation—they never grant fallback privileges.
- **Declaration-derived enforcement (distinct error codes)**:
  - **`LOCAL_APP_OPERATION_UNAVAILABLE`**: The called operation requires an `app_access` domain not covered by the App's active declaration generation. Update `app_access` in `nimi.app.yaml`, re-run `sync` and `check`, re-register or update the App so the new declaration generation takes effect, and establish a fresh session—do not send users looking for a per-domain toggle in Home.
  - **`LOCAL_APP_SESSION_REVOKED`**: The protected session expired, was revoked, or became stale after a registration or declaration generation change; establish a fresh session.
  - **`LOCAL_APP_ACCESS_DENIED`**: Caller assertion failed against the active session or access boundary.
- **Integration permissions**: Invoking external or App-provided integrations requires per-connection operation permissions in addition to `integration.consume` (missing grants return `reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE'` with `'INTEGRATION_PERMISSION_REQUIRED'` in `asNimiError(error).details?.reasonMetadata?.integration_reason` or `error.message`).

## Source Basis

- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/runtime/security-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/security-core.authority.yaml)
- [`runtime/internal/appaccess/declaration.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/appaccess/declaration.go)
- [`runtime/internal/localappop/contract.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/localappop/contract.go)
- [`runtime/internal/services/app/local_app_session_kernel.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/app/local_app_session_kernel.go)
- [`app-tools/lib/app-access-declaration.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-access-declaration.mjs)

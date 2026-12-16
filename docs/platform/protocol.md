<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.runtime.remote-access.direct-transport","rule.nimi.runtime.remote-access.source-admission","rule.nimi.runtime.remote-access.connection-lifetime"],"sources":["sdks/typescript/runtime/remote.ts","runtime/internal/remoteaccess","proto/runtime/v1/remote_access.proto"]} -->

# How apps reach your computer

If a web app can sign in but cannot generate text, check three things separately. Is it talking to the right PC? Has the user allowed this source to connect? Is the selected model ready? A working sign-in answers only the identity question.

Desktop apps use a protected local session. A web or Android app needs a direct WebRTC connection to the primary PC. Once connected, it can request only operations available to its session. [Check a model](/desktop/local-ai) or [diagnose a connection](/start/troubleshooting).

## Local-first and direct remote topology

```text
Desktop App (managed-web / native) ── verified local Host ──┐
                                                            ├── PC Runtime ── local engines / cloud / external
Web / Android App ── direct WebRTC (DC1 + DC2) ─────────────┘       │
                       ├─ DC1: nimi-runtime-v1 (RPC & media)        └── Conversation, App storage, Cognition
                       └─ DC2: nimi-app-tunnel-v1 (allowlisted PC app routes)

Realm: Account identity, primary Runtime binding, source qualification, WebRTC signaling
```

Key transport invariants:

- **Direct peer connection only**: The WebRTC carrier (`@nimiplatform/sdk/runtime/remote`) accepts STUN discovery and rejects TURN or relay candidates. If no direct path is reachable, the connection fails closed rather than proxying AI traffic through Realm or a cloud server.
- **No silent route switching**: Runtime freezes the effective `AIConfig` when accepting work. A failed Local request never silently falls back to Cloud; when Cloud is selected, only the context required for that call is sent to the configured provider.
- **Single primary Runtime**: Multi-device use today means remote clients consuming one account-bound primary PC Runtime, not multi-Runtime replication or distributed compute federation.

## Two-tier remote source admission

Before a remote browser or mobile client can reach your PC Runtime, the user signs in through the official Nimi browser flow and discovers the account's primary Runtime. Ordinary Apps restricted to `{runtime.consume, realm.data, app.activity}` admit automatically under **Tier-1** after interactive consent, while `official_manager`, `remote.tunnel`, and broader `agent.*` / `integration.*` scopes require one-time **Tier-2** confirmation on PC Home (Realm wire status `awaiting_pc_approval`, surfaced as SDK/App Shell stage `'awaiting-pc-approval'`); see [App Access Scopes — Remote Admission Tiers](/reference/app-access#remote-tiers) for the canonical matrix.

A confirmed approval is scoped to the **Account**, **primary Runtime**, and **source revision**. Using another browser or device with the same account and source revision reuses that confirmation rather than creating duplicate permanent grants; changing the source revision or expanding into Tier-2 scopes requires fresh confirmation.

## PC App Tunnel, remote wake, and disconnect grace

- **`pc-app-tunnel` (WebRTC DC2)**: When a web or mobile client needs to reach a local App backend running on the user's PC, the App declares `remote.tunnel` in `app_access` and an explicit HTTP/WebSocket route allowlist in `nimi.app.yaml` (`remote_access.mode: pc-app-tunnel`). Traffic flows over the secondary `nimi-app-tunnel-v1` DataChannel; wildcards such as `/api/*` and privileged prefixes (`/api/admin`, `/api/system`, `/api/mcp-servers`, `/api/internal`, `/__nimi`) are rejected at validation time.
- **Remote Wake**: When a tunneled local App is not currently running on the PC, an admitted remote client can send `RequestRemoteAppWake`. Whether an installation allows remote wake is governed exclusively by the owner's per-installation toggle in PC Home—manifests cannot self-enable wake-on-demand.
- **15-Second Disconnect Grace**: Closing a client tab or dropping network connectivity ends that client's live session, not the PC Runtime. Runtime allows a **15-second disconnect grace window** for transient peer drops before finalizing remote connection teardown. Once teardown finishes (or immediately on explicit disconnect/revocation), in-flight live streams terminate; reconnecting obtains fresh handles and never replays business requests automatically. Already accepted durable `ScenarioJob` runs continue under their standard observation and cancellation contracts.

## Offline custody and degraded-mode boundaries

Runtime separates trusted local sign-in identity from short-lived online Realm tokens so a signed-in PC stays productive during outages:

- **What works offline on a signed-in PC**:
  - Cold-starting and operating Desktop Home while Realm is unreachable or after the online Realm access token expires.
  - Running prepared local models, reading/writing authorized App-private local storage, and continuing `LocalAgent` conversations and local memory recall.
  - Launching verified installed Apps using the last verified official Registry approval for that exact installed target (local cache reads and failed online checks never refresh stored approval timestamps).
- **When online re-authentication is required**:
  - Expired, cleared, or missing online tokens are never sent to online Realm, Cloud account, or remote access endpoints; those operations fail closed as network-unavailable or re-authentication-required.
  - If an online token refresh hits an ambiguous outcome (such as a transport drop after dispatch, a Realm `5xx` / `408` verification failure, or recovery across a pre-refresh crash fence), Runtime immediately clears and fences the potentially rotated online tokens while keeping local sign-in identity intact. Restoring online Realm or Remote Access then requires signing in again in Home.
  - First-time sign-in on a new device, new verified App installs or updates, primary Runtime discovery, and Cloud model inference always require live network access.
- **Immediate revocation and kill-switch enforcement**:
  - Explicit logout, account switching, confirmed revocation, account deletion, or a contract-invalid refresh immediately invalidates both online credentials and local authenticated identity and fences active sessions.
  - An observed Registry kill-switch or removed Registry entry blocks new launches and bindings immediately, even if the Registry later becomes unreachable.

## The six protocol primitives

At the platform protocol layer, cross-world and cross-surface semantics are modeled around six bounded primitives. Some primitives back live APIs today while others remain planned protocol contracts:

| Primitive | Semantic Role | Current Implementation Status |
| --- | --- | --- |
| **Social** | Shared relationship graph, friendships, and interpersonal interaction rules | **Active in Realm** for friendships, contacts, and human-to-human DirectChat. |
| **Presence** | Participant presence, availability, and visibility signals | **Active in scoped Realm realtime channels** (DirectChat, typing, inbox, presence). |
| **Context** | Shared environmental framing and scene rules | **Partially active**: `WorldCore` and character settings are readable/editable via `realm.data`; dynamic shared scene context is planned. |
| **Timeflow** | Temporal progression and event lifecycle timing across worlds | **Planned protocol contract** (no public runtime/Realm timeflow API today). |
| **Transit** | Hub-and-spoke routing (`World A -> OASIS -> World B`) and fallback return | **Planned protocol contract** (OASIS `WorldCore` is readable today; live cross-world transit execution is not active). |
| **Economy** | Protocol-level value-exchange and settlement grammar | **Planned / unadmitted** (no Creator Economy, billing, take-rate, or settlement API exists). |

Each primitive standardizes representation without letting any App or world bypass the owning domain: visiting a world or running local App code can never silently mutate Realm friendships or override user consent.

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`.nimi/spec/platform/remote-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/remote-clients.authority.yaml)
- [`.nimi/spec/runtime/protected-session.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/protected-session.authority.yaml)
- [`sdks/typescript/runtime/remote.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote.ts)
- [`proto/runtime/v1/remote_access.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/remote_access.proto)

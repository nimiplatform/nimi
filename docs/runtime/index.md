# How Nimi Runtime runs your App’s requests

A reader on a phone can ask for a summary using a model configured on the user’s PC. The App submits text through the TypeScript SDK. Runtime verifies the session and App permissions, resolves the selected model and returns the response. Your App decides how to present the summary and whether to save it.

## Follow a request

| Question | Guide |
| --- | --- |
| Who can connect to the PC? | [Account, session and remote access](/runtime/account-and-session) |
| Which model runs, and where does the input go? | [29 AI capabilities](/reference/capabilities) · [Local models](/runtime/local-models) · [Cloud and external services](/runtime/connectors-and-providers) · [Outbound checks](/runtime/ai-risk-control) |
| How do I stop a reply or recover an interrupted job? | [Streams, jobs and live sessions](/runtime/streaming) |
| How do I keep images, audio or a custom voice? | [Media inputs and results](/runtime/multimodal) · [Voice assets](/runtime/voice-asset-lifecycle) |
| Can I invite an existing Agent or call another App? | [Agent work and memory](/runtime/agents-and-memory) · [Integrations and App Activity](/runtime/integrations) |
| How do I investigate a failed call on the PC? | [Local diagnostics](/runtime/audit-local) · [Startup and configuration](/runtime/cli-and-config) |

For your first implementation, [send a request from an App](/sdk/first-ai-call). The Go daemon and CLI live in `runtime/`. The service map below helps contributors trace an SDK operation to the service handling it.

## System Layer Architecture

```text
+-----------------------------------------------------------------------------+
|  Clients & Apps                                                             |
|  - Desktop Home & native/managed-web Apps  (protected local IPC / NAPI)     |
|  - Hosted Web, Self-hosted Web & Android Apps (WebRTC DC1/DC2, STUN-only)   |
+--------------------------------------+--------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
|  Nimi Runtime (Go Daemon — 21 gRPC Services in proto/runtime/v1/)           |
|                                                                             |
|  [Identity & Security]   Account / Protected Sessions / JWT / Remote Access |
|  [AI Execution Plane]    L1 Media Custody -> ResolvedAssembly -> L2 Dialect |
|  [LocalAgent & Brain]    Conversation / Utopia Life / agent.work / Sessions |
|  [App Carrier Surface]   Packages / Private Storage / Activity / Dev Mode   |
|  [Ecosystem & Ops]       Integrations (App/MCP/Msg) / Audit / Health / Ctrl |
+------------------+-----------------------------------+----------------------+
                   |                                   |
                   v                                   v
+--------------------------------------+  +-----------------------------------+
|  Compute Backends                    |  |  Embedded & External Domains      |
|  - Managed Local: llama.cpp, sd.cpp, |  |  - Cognition (in-process Go):     |
|    audio/speech, spaCy NLP workers   |  |    Memory Bank + Agent Source DBs |
|  - External Executors: Ollama,       |  |  - Realm (external platform):     |
|    ComfyUI (same-host, LAN, cloud)   |  |    Account OAuth, Worlds,         |
|  - Cloud Connectors: 49 configs      |  |    Characters, WebRTC Signaling   |
+--------------------------------------+  +-----------------------------------+
```

Realm handles account identity, worlds, characters, and WebRTC signaling only—AI prompts, outputs, and files travel directly between the client and the user's PC Runtime (or the user's chosen provider), never through Realm.

## Contributor Reference: Complete gRPC Service Map (21 Services)

All Runtime wire contracts live under `proto/runtime/v1/*.proto`. Ordinary third-party Apps reach Runtime through typed SDK methods rather than calling raw gRPC directly; Desktop Home and trusted host components invoke privileged management services over the protected local carrier.

| Domain | gRPC Service | Proto File | Primary Responsibility |
| --- | --- | --- | --- |
| **AI Execution** | `RuntimeAiService` (30 RPCs) | `ai.proto` | Slot-based `AIConfig`, `StreamLocalAppTextTurn`, synchronous Scenarios, durable Scenario Jobs, artifacts, voice assets, scheduling peek |
| **AI Execution** | `RuntimeAiRealtimeService` (6 RPCs) | `ai_realtime.proto` | Bidirectional `realtime.interact` sessions (`OpenRealtimeSession`, input append, owner control, output stream, interrupt, close) |
| **AI Execution** | `RuntimeAiVisualSessionService` (5 RPCs) | `ai_realtime.proto` | Continuous visual interaction sessions (`OpenVisualSession`, input append, interrupt, close, event stream) |
| **AI Execution** | `RuntimeAiVideoSessionService` (4 RPCs) | `ai.proto` | Frame-oriented live video sessions (`OpenVideoSession`, `SubmitVideoSessionFrame`, `ReadVideoSessionResult`, `CloseVideoSession`) |
| **AI Execution** | `RuntimeArtifactService` (3 RPCs) | `artifact_service.proto` | Artifact byte reads, puts, and generated voice artifact cleanup |
| **Local Compute** | `RuntimeLocalService` (46 RPCs) | `local_runtime.proto` | Machine Loadouts, ModelAsset import/verification, local catalog & transfers, environment dependency jobs, Product Control data root, device profile |
| **Providers & External** | `RuntimeConnectorService` (11 RPCs) | `connector.proto` | Cloud Connector CRUD, sealed credential custody, health tests, live model discovery, provider catalog |
| **Providers & External** | `RuntimeExternalExecutorService` (9 RPCs) | `external_executor.proto` | Explicitly registered Ollama and ComfyUI executors, health checks, model discovery, and saved workflow targets |
| **Identity & Sessions** | `RuntimeAccountService` (10 RPCs) | `account.proto` | Loopback OAuth login/logout, account switching, offline continuity, Realm unary brokering, primary Runtime preparation |
| **Identity & Sessions** | `RuntimeAuthService` (5 RPCs) | `auth.proto` | Protected Desktop and Local App session opening, renewal, process rebinding, and end-of-session wait |
| **Identity & Sessions** | `RuntimeRemoteAccessService` (12 RPCs) | `remote_access.proto` | Direct WebRTC peers (`nimi-runtime-v1`), Tier-1/Tier-2 source admission, PC App Tunnel (`nimi-app-tunnel-v1`), per-install remote wake |
| **LocalAgents** | `RuntimeAgentService` (74 RPCs) | `agent_service.proto` | LocalAgent materialization, Conversations, Utopia autonomy, `agent.work`, realtime voice, embodiment, shared `AIConfig`, and Cognition memory controls |
| **LocalAgents** | `AgentSessionService` (19 RPCs) | `agent_session.proto` | Cross-body session routing, PC work handoff receiver (`agent.body.pc`), body carrier heartbeats, outbox delivery, side-effect authorization |
| **App Carrier** | `RuntimeAppService` (21 RPCs) | `app.proto` | Protected App launch/bind, App-private JSON and binary asset storage, artifact adoption, inter-app messaging (`SendAppMessage`, `SubscribeAppMessages`) |
| **App Carrier** | `RuntimeAppPackageService` (17 RPCs) | `app.proto` | Approved catalog and local package install, repair, update, uninstall, and job queue controls |
| **App Carrier** | `RuntimeAppActivityService` (8 RPCs) | `app_activity.proto` | Account-scoped App activity/todo feed publication, subscriptions, read markers, and cross-app open handoff |
| **App Carrier** | `RuntimeDevelopmentService` (9 RPCs) | `development.proto` | Runtime-owned Developer Mode, local dev project registration, and loopback WebRTC dev peer bridging |
| **Ecosystem** | `RuntimeIntegrationService` (19 RPCs) | `integration.proto` | Consumer invocation/subscriptions, App-hosted integration providers, MCP/messaging connection setup, and per-operation permissions |
| **Ecosystem** | `RuntimeRealmRealtimeService` (6 RPCs) | `realm_realtime.proto` | Runtime-mediated Realm realtime channels, chat listing, event subscriptions, and acknowledgements |
| **Operations** | `RuntimeAuditService` (9 RPCs) | `audit.proto` | Runtime health, Desktop AI activity snapshots, usage summaries, cloud history, bounded Desktop audit views, and audit stream export |
| **Operations** | `RuntimeServiceControlService` (3 RPCs) | `runtime_service_control.proto` | Controlled service restart, stop, and service state queries |

## Related Documentation

- [SDK Overview](/sdk/)
- [Platform Protocol Architecture](/platform/protocol)
- [Troubleshooting](/start/troubleshooting)

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`proto/runtime/v1/ai.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/ai.proto)
- [`proto/runtime/v1/local_runtime.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/local_runtime.proto)
- [`runtime/README.md`](https://github.com/nimiplatform/nimi/blob/main/runtime/README.md)

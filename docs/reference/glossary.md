<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","definition.nimi.platform.product-lifecycle.home-surface"],"sources":["app-tools/README.md","packages/app-shell/README.md","nimi-cognition/README.md"]} -->

# Glossary

**Home** is where the user manages the computer’s AI resources. **Nimi Center** is where they choose which of those resources an App uses. The App addresses a **slot**, and **Runtime** routes the request.

## Product and services

| Term | Definition |
| --- | --- |
| **Nimi** | A user-controlled AI foundation for Apps on different devices. Today it includes an open-source, local-first personal AI product and an App ecosystem built around the user’s PC Runtime. |
| **Nimi Home** | The replaceable user-facing entry point and control center for managing Runtime, AI models, Apps, remote approvals, and companions. Delivered as **Desktop Home** and **Nimi Home Web**. |
| **Desktop Home** | The installed Electron desktop application (`apps/desktop`, Windows x86_64 and macOS arm64) implementing Nimi Home, supervising local Apps, and handling Tier-2 remote approvals and local AI setup. |
| **Nimi Home Web** | The bounded authenticated browser surface under `/account` on `apps/web` (`nimi.ai`) for account/security settings, Explore, published Web App launch, primary Runtime connection, and verified `official_manager` remote management. |
| **Realm** | External server-side ecosystem platform (not in this public repo) owning Account identity, OAuth, social graph, human DirectChat, persistent Characters, Worlds (`WorldCore`), primary Runtime binding, and WebRTC signaling. |
| **Runtime** | The local Go daemon and CLI (`runtime/`) on the user's PC owning local/cloud/external AI execution, Connectors, Loadouts, slot-addressed `AIConfig`, `LocalAgent` execution, App-private storage, protected sessions, direct WebRTC access, and local audit. |
| **Cognition** | Independent Go module (`nimi-cognition/`) embedded in-process behind Runtime's typed bridge, owning `LocalAgent` long-term **Memory** and snapshot-bound typed **Agent Source** indexing. |
| **Primary Runtime** | The single account-bound PC Runtime that serves local Desktop Apps and admitted remote Web/Android clients for that account. |
| **Desktop display app** | An independently authorized desktop app. A display-only receiver gets the selected work and permitted signals for one partner. |
| **Zhiyu (织羽)** | An independently developed companion chat app. Compatible versions of Home let you choose an installed, authorized chat app to continue a conversation. |
| **Harness** | Reference PC workspace execution body (`apps/harness`, declaring `agent.body.pc`) that runs supervised file/terminal/tool steps and both consumes and provides Integrations. |

## App architecture and carriers

| Term | Definition |
| --- | --- |
| **App Shell (`@nimiplatform/app-shell`)** | Framework-agnostic Shadow DOM platform shell (`<nimi-shell>`, `<nimi-model-pill slot-id>`, Nimi Center with its connection indicator, tunnel preload bridge, and `./mobile` Capacitor plugin). Zero React or Kit required for ordinary Apps. |
| **Nimi Center** | The unified control panel inside `@nimiplatform/app-shell` (`shell.openCenter()`) where users manage account connection, declared `ai_slots`, and partner settings without Apps building custom model drawers. |
| **Kit (`@nimiplatform/kit`)** | Optional React 19 + Tailwind v4 UI primitive and feature toolkit (`chat`, `avatar`, `agent-center`, `model-config`, `generation`) plus Electron/Rust protected-local host infrastructure. |
| **Carrier** | Target runtime host for a Nimi App declared in `nimi.app.yaml` `carriers`: **`managed-web`** (default sandboxed universal desktop web App), **`native`** (platform-specific Electron App), **`web`** (Hosted Web `*.nimi.xyz` or standalone HTTPS), or **`mobile`** (Android Capacitor). |
| **Hosted Web** | Nimi-managed edge hosting (`https://<slug>.nimi.xyz`) for immutable static `web` App ZIP releases, injecting App Shell bootstrap scripts via Cloudflare `HTMLRewriter`. |
| **PC App Tunnel (`pc-app-tunnel`)** | Secondary WebRTC DataChannel (`nimi-app-tunnel-v1`, DC2) letting admitted remote Web/mobile clients invoke explicitly allowlisted HTTP/WebSocket routes on a PC-hosted App without TURN/relay. Requires `remote.tunnel` in `app_access` (Tier-2). |
| **Nimi App Registry** | [Public GitHub registry](https://github.com/nimiplatform/nimi-app-registry) of reviewed product, source and release metadata. Publishers keep their repositories and immutable GitHub Releases. See [publishing](/ship/). |
| **Storefront v2** | Localized App listing schema (`metadata.storefront.schema_version: 2`, `locales.<lang>`, `NIMI_APP.md`) validated and packaged via `nimi-app check/pack --storefront`. |

## Working across Apps

| Term | When to use it |
| --- | --- |
| [Integration (`integration.consume` / `integration.provide`)](/runtime/integrations) | Consume or provide typed operations across Apps and connected services (such as MCP). Consumers call `listCatalog` / `invoke`; local PC providers register via `registerProvider` and isolate caller-owned data using Runtime's `consumerRef`. |
| **`consumerRef`** | Runtime-issued, account-scoped identifier of the calling consumer passed to an Integration provider on every polled call so the provider enforces per-caller object isolation. |
| [App Activity](/runtime/integrations#activity) | Publish a status update or to-do and let the user open the original item in its source App. |
| [Agent Work](/runtime/agents-and-memory#agent-work) | Give a selected Agent a task with your App’s material and tools. Your App manages the workflow and decides whether the result meets the goal. |
| **App Body (`agent.body.app`)** | Replaceable App-scoped execution body through which a `LocalAgent` can perform scoped actions inside an App (analogous to `agent.body.pc` for PC workspaces). |

## AI execution and configuration

| Term | Definition |
| --- | --- |
| **AI Slot (`ai_slots`)** | Semantic, slug-addressed capability slot (`^[a-z][a-z0-9_-]{0,31}$`, e.g. `main`) declared in `nimi.app.yaml`, mapped to one of the 29 canonical capability IDs and optional `local_only` / `allowed_routes` bounds. |
| **Loadout** | Machine-local execution recipe pairing verified local model weights with engine parameters for a canonical capability, managed in Desktop Home. |
| **Connector** | Runtime-managed cloud provider credential and endpoint binding (API key, OAuth/plan connector, or OpenAI-compatible endpoint) stored in OS-protected custody. |
| **External Executor** | Local or network external inference service (such as Ollama or ComfyUI) registered with Runtime (`external` route) so Apps consume it through standard capability contracts. |

## Key `WorldCore` and `LocalAgent` fields

| Entity / Field | Definition |
| --- | --- |
| **`WorldCore`** | Realm's canonical world record: `id`, `schemaVersion`, `contentRevision`, `contentHash`, `origin`, `visibility` (`private \| unlisted \| public \| system`), `lorebookDeclaration`, `core`, `createdAt`, `updatedAt`, `creatorId`. |
| **`baseContentHash`** | Optimistic concurrency token required when calling `replace` on `WorldCore`, `WorldCharacter`, or `PersonaCharacter`; must match the current `contentHash` in Realm. |
| **OASIS** | The unique platform-owned system main world (`system` visibility) serving as the protocol's hub-and-spoke transit and fallback return anchor. |
| **`LocalAgent`** | Runtime-materialized companion instantiated from an acquired Realm `PersonaCharacter` or `WorldCharacter`, with Runtime-owned Brain/Conversation and Cognition-owned long-term Memory. |
| **`agentHandle`** | Opaque, **session-scoped** reference (`agent_ref_...`) minted by Runtime for one App session and generation. Receiving Apps never reuse another App's handle as authority; they resolve their own handle from Runtime. |
| **`conversationAnchorId`** | Identifier linking authorized surfaces to a `LocalAgent`'s single durable Runtime-owned `Conversation`. Acts as a locator, never an access credential. |

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/platform/product-lifecycle.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/product-lifecycle.authority.yaml)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
- [`nimi-cognition/README.md`](https://github.com/nimiplatform/nimi/blob/main/nimi-cognition/README.md)

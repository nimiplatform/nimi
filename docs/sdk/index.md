---
aside: false
---

<!-- nimi-docs: {"authority":["rule.nimi.sdks.client-core.remote-runtime-carrier"],"sources":["sdks/typescript/package.json","sdks/typescript/root-client.ts","sdks/typescript/core/app/portable-client.ts","packages/app-shell/package.json","sdks/typescript/adapters/vercel-ai/package.json"]} -->

# Use the TypeScript SDK in your App

Keep your editor, accounts and storage. To add a summary button, declare a `text.generate` slot, let the user choose a model in Nimi Center and call it through `shell.scope.client`. Your code can use the same slot for a local, external or cloud model without storing the user’s provider key.

[Get the first response](/sdk/first-ai-call) · [Connect an existing App](/build/#adopt) · [Create a project](/start/create-an-app)

## Choose an operation

| What you’re building | Where to start |
| --- | --- |
| A reply that streams and can be stopped | [Text generation and cancellation](/sdk/first-ai-call) · [Let users switch models](/sdk/ai-config-surface) |
| A search or extraction feature | [Structured output, tools, embeddings and reranking](/sdk/tools-and-structured) |
| An existing Vercel AI SDK 7 workflow | [Adapt `generateText` or `streamText`](/sdk/adapters) |
| Image generation, transcription or speech | [Submit a media job and keep its result](/runtime/multimodal) |
| A task for an existing Agent | [Use an Agent’s permitted memory without reading private chat](/runtime/agents-and-memory) |
| An operation another App can use | [Discover, authorize and provide integrations](/runtime/integrations) |
| A draft that survives reopening the App | [Private storage and permissions](/build/storage-and-access) |
| A world or a character editor | [Realm and World client](/sdk/realm-world-client) |
| Recovery after a disconnect | [Clients and transport](/sdk/runtime-client) · [Diagnose errors and test](/sdk/transport-and-error) |

::: details Method lookup

| Operation | Recommended Entrypoint | Guide |
| --- | --- | --- |
| Single-turn text generation | `client.ai.scenario.execute({ type: 'text-generate', ... })` | [First AI Call](/sdk/first-ai-call) |
| Streaming text, cancellation, and reasoning summaries | `createNimiLocalAppTextModel(client.ai, { slotId })` from `@nimiplatform/sdk/ai` | [First AI Call](/sdk/first-ai-call) |
| JSON Schema structured output & caller-owned tool loops | `createNimiLocalAppTextModel(client.ai)` (`responseFormat`, `tools`, `turnItems`) | [Tools & Structured Output](/sdk/tools-and-structured) |
| Embeddings, reranking, and calibrated decisions | `client.ai.scenario.execute({ type: 'text-embed' \| 'text-rerank' \| 'text-decide', ... })` | [Tools & Structured Output](/sdk/tools-and-structured) |
| Durable Scenario Jobs (all 24 async media, vision, document, music & annotation types) | `client.ai.scenarioJobs.{submit,lookupSubmission,subscribe,get,cancel}` + `client.ai.artifacts.{uploadStream,read}` | [Multimodal Media](/runtime/multimodal) · [Capabilities Reference](/reference/capabilities) |
| Realtime & visual sessions | `client.ai.realtime.*`, `client.ai.visualSessions.*` (and native `client.ai.videoSessions.*`) | [Streaming & Live Sessions](/runtime/streaming) |
| Custom voice assets | `client.ai.voiceAssets.{list,get,delete}` + `voice-create` Job | [Voice Asset Lifecycle](/runtime/voice-asset-lifecycle) |
| AI slot configuration and option discovery | `shell.openCenter(...)` + `client.aiConfig.{get,overwrite,listOptions,seedFromAccountDefault,deleteSlot}` | [AI Config Surface](/sdk/ai-config-surface) |
| LocalAgents, Agent Work & conversations | `client.agents`, `client.agentWork`, `client.agentConfigure`, `client.conversation`, `client.embodiment` | [Agents & Memory](/runtime/agents-and-memory) |
| Cross-App Integrations & Activity handoffs | `client.integration.{listCatalog,invoke,getCall,...}` (native provider: `registerProvider`, `pollProvider`, `completeProvider`, `unregisterProvider`), `client.activity.{put,list,subscribe,open,onOpenRequest}` | [Integrations & Activity](/runtime/integrations) |
| Private App JSON & binary asset storage | `client.storage.documents.*`, `client.storage.assets.{write,read,adoptArtifact,delete}` | [Storage & App Access](/build/storage-and-access) |
| Vercel AI SDK 7 integration | `createNimiLocalAppVercelLanguageModel({ ai: client.ai })` from `@nimiplatform/sdk-adapter-vercel-ai` | [Adapters](/sdk/adapters) |
| Realm worlds and owned persona characters | `client.realm.worldCore`, `client.realm.personaCharacter` | [Realm & World Client](/sdk/realm-world-client) |
| Typed errors, offline detection, and unit tests | `isNimiError`, `asNimiError`, `extractNimiErrorFields`, `classifyOfflineError` (`./types`); `createNimiMockModel` (`./testing`) | [Transport, Errors & Testing](/sdk/transport-and-error) |

:::

## Get the right client

Start with App Shell. It provides a client for your desktop, Web or Android App once the user has signed in and connected. If you maintain a host or standalone service, choose the corresponding entry below.

| Target Environment | Entrypoint | Client Type | When to Use |
| --- | --- | --- | --- |
| Nimi Apps (Desktop, Web, Android) | `waitForNimiShell()` from `@nimiplatform/app-shell` → `shell.scope.client` | `NimiAppRuntimeClient` | Common App operations across platforms. Check availability on the current client for optional methods. |
| Native Desktop Host Bootstrap | `createNimiClient({ localApp: { standardShell } })` from `@nimiplatform/sdk` | `NimiLocalAppClient` | Host-bound native Desktop surface injected over an admitted preload shell. Extends the portable subset with native-only operations (`integration` provider methods `registerProvider`/`pollProvider`/`completeProvider`/`unregisterProvider`, `ai.videoSessions`, `storage.assets.reveal`, `realm.chat`, `realm.realtime`, `agentRealtime`, `lifeSpace`, `auth.status`, `currentUser.get`, `host.getLocale`). |
| Authorized Node.js Scripts & Backends | `createRuntime()` from `@nimiplatform/sdk/runtime`, `createRealm()` from `@nimiplatform/sdk/realm` | `Runtime`, `Realm` | Standalone backend services, CLIs, or host tooling managing their own admitted transport or Realm credentials outside an App shell. |

### Ordinary Nimi Apps (`@nimiplatform/app-shell`)

This helper assumes a slot named `main`. `waitForNimiShell()` waits for the shell to initialize. A null `scope` means the user still needs to sign in or connect, so open the `account` section; open `models` only once connected when the `main` slot is still unset.

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function getActiveClient(): Promise<NimiAppRuntimeClient> {
  const shell = await waitForNimiShell();
  if (!shell.scope) {
    shell.openCenter({ section: 'account' });
    throw new Error('Sign in and connect to your Nimi Runtime first.');
  }
  const slot = shell.getSlotState('main');
  if (!slot || slot.source === 'unset' ||
      !['local-configured', 'cloud-configured', 'external-configured'].includes(slot.posture)) {
    shell.openCenter({ section: 'models', slotId: 'main' });
    throw new Error('Select a model for the main slot first.');
  }
  return shell.scope.client;
}
```

### Native host bootstrap (`createNimiClient`)

`createNimiClient` in `@nimiplatform/sdk` strictly accepts `{ localApp: { standardShell } }` and returns a `NimiLocalAppClient`. Passing any other configuration shape fails immediately with `SDK_CLIENT_CONFIG_INVALID`.

If an App tries to request protected AI, configuration, storage or machine operations through standalone `createRuntime()`, it lacks the verified host session. For `SDK_RUNTIME_METHOD_UNAVAILABLE` or `PROTECTED_ORIGIN_ROLE_MISMATCH` in an App, check the entry point first.

## Package versions

For the following examples use [compatible packages](/start/install). Kit is optional for ordinary frontends, and the Vercel adapter is a separate install.

- `@nimiplatform/sdk` `0.26.0`
- `@nimiplatform/app-shell` `0.26.0`
- `@nimiplatform/kit` `0.26.0`
- `@nimiplatform/sdk-adapter-vercel-ai` `0.10.0` (peer dependency `@nimiplatform/sdk@^0.26.0`, `ai@^7.0.0`, `@ai-sdk/provider@^4.0.0`)

## Client overview

<SdkSurfaces />

## Public export subpaths

`@nimiplatform/sdk` publishes 17 public entrypoints in `sdks/typescript/package.json`. Framework adapters are published as separate packages.

| Subpath | Target Module | Responsibility |
| --- | --- | --- |
| `@nimiplatform/sdk` | `index.ts` | Root entrypoint re-exporting `createNimiClient`, core App/AI/Runtime/Realm factories, contract helpers, and primary error utilities. |
| `@nimiplatform/sdk/app` | `core/app/index.ts` | Portable `NimiAppRuntimeClient`, native `NimiLocalAppClient`, `NimiLocalAppStandardShell`, and typed App domain operation surfaces. |
| `@nimiplatform/sdk/ai` | `core/ai/index.ts` | `NimiAiModel`, `createNimiLocalAppTextModel`, `createNimiRuntimeAIModel`, `collectNimiTextStream`, and AIConfig validation/types. |
| `@nimiplatform/sdk/runtime` | `runtime/index.ts` | Standalone `createRuntime`, `createRuntimeElectronIpcTransport`, `createNimiRuntimeLocalEnvironmentClient`, and Runtime method module groups. |
| `@nimiplatform/sdk/runtime/remote` | `runtime/remote.ts` | Direct WebRTC `connectRemoteRuntime`, `RemoteRuntimeAppConnection`, `createBrowserRuntimePeer`, and remote tunnel helpers. |
| `@nimiplatform/sdk/runtime/generated` | `runtime/generated.ts` | Generated Runtime protobuf DTO types, enum constants, wire codecs, and RPC auth posture descriptors. |
| `@nimiplatform/sdk/runtime/host` | `runtime/host.ts` | Host-only `createNimiHostRuntimeTypedClient`, host wire codecs, AIConfig request decoders, and connector auth acquisition helpers. |
| `@nimiplatform/sdk/runtime/wire-types` | `runtime/wire-types/index.ts` | Generated public wire-type contracts and enum sets for identity, agent participation, local memory, reason codes, and AI scenarios. |
| `@nimiplatform/sdk/realm` | `realm/index.ts` | Standalone `createRealm` facade and Realm HTTP method modules for authorized external scripts and backend tools. |
| `@nimiplatform/sdk/realm/runtime-client` | `realm/runtime-client.ts` | Official remote source login (`prepareRuntimeClientLogin`, `completeRuntimeClientLogin`, `readRuntimeClientSource`) and `RuntimeClientSession`. |
| `@nimiplatform/sdk/realm/generated` | `realm/generated.ts` | Generated public Realm DTO models (`RealmModel<Name>`) and typed operation response/request aliases. |
| `@nimiplatform/sdk/types` | `types/index.ts` | `JsonValue` primitives, `NimiError`, `isNimiError`, `extractNimiErrorFields`, `ReasonCode`, offline classifiers, retry helpers, and ID/ULID generators. |
| `@nimiplatform/sdk/contracts` | `core/contracts/index.ts` | Open platform contract primitives (`textPart`, `NimiMessage`, `NimiFunctionTool`, `NimiRunEvent`, `NimiUsage`, capability manifests). |
| `@nimiplatform/sdk/testing` | `core/testing/index.ts` | Deterministic unit-test doubles (`createNimiMockModel`, `createNimiTestingHarness`, `createNimiTestingAiModel`, stream/schema assertions). |
| `@nimiplatform/sdk/features/conversation` | `features/conversation/index.ts` | Conversation history budgeting, window measurement, and streaming text accumulator utilities. |
| `@nimiplatform/sdk/features/generation` | `features/generation/index.ts` | Media generation scenario builders and Scenario Job helpers for standalone `Runtime` clients (ordinary Apps call `shell.scope.client.ai.scenarioJobs` directly). |
| `@nimiplatform/sdk/features/evaluation` | `features/evaluation/index.ts` | Golden-run assertions, adapter capability parity checks, and structured JSON output parse/repair helpers. |

Only the 17 subpaths listed above are exported by `@nimiplatform/sdk`; imports from retired or undeclared subpaths fail closed at resolution time. For App session bootstrapping, ordinary `web` and `managed-web` Apps import `@nimiplatform/app-shell` (host-injected runtime), `native` Electron renderers and standalone self-hosted sites outside `nimi-app` use `@nimiplatform/app-shell/runtime`, and `mobile` Android Capacitor Apps use `@nimiplatform/app-shell/mobile` — see [Connect a Web App](/start/connect-web-app) and [Connect an Android App](/start/connect-android-app).

## Public import boundaries

Observe four boundary rules across all App and integration code:

1. **Import only declared package exports**: Never import from `runtime/internal/**`, `kit/internal/**`, `sdks/typescript/core-generated/**`, or unexported relative paths. Internal packages refactor without deprecation cycles.
2. **Preserve Runtime and Realm mediation**: Ordinary Apps consume platform capabilities through `shell.scope.client`. Do not craft raw loopback gRPC calls, scrape local files or ports, or send side-channel `/api/...` requests directly to Realm.
3. **Keep credentials and provider keys out of App code**: Never embed commercial API keys, user tokens, or hardcoded provider/model IDs. Declare capabilities and AI slots in `nimi.app.yaml` and route through user-configured AIConfig.
4. **Separate host tooling from third-party Apps**: Privileged surfaces such as `@nimiplatform/sdk/runtime/host`, `createNimiRuntimeLocalEnvironmentClient`, and Kit's `ModelConfigAIConfigSurface` / `AppModelConfigSurface` belong exclusively to controlled hosts (such as Nimi Home) and are rejected in ordinary Apps—App Tools static checks block forbidden host-only imports at build time.

## Source Basis

- [`.nimi/spec/sdks/client-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/client-core.authority.yaml)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)
- [`sdks/typescript/package.json`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/package.json)
- [`sdks/typescript/root-client.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/root-client.ts)
- [`sdks/typescript/core/app/portable-client.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/portable-client.ts)
- [`packages/app-shell/package.json`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/package.json)
- [`runtime/internal/grpcserver/interceptor_public_transport.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/grpcserver/interceptor_public_transport.go)

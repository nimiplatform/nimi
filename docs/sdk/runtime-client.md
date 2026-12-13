<!-- nimi-docs: {"authority":["rule.nimi.sdks.client-core.remote-runtime-carrier","rule.nimi.runtime.remote-access.operation-carrier","rule.nimi.runtime.ai-provider.media-upscale-contract","rule.nimi.runtime.ai-provider.dialect-local-diffusion"],"sources":["sdks/typescript/package.json","sdks/typescript/runtime/remote.ts","sdks/typescript/runtime/remote-app.ts","sdks/typescript/runtime/runtime-local-environment-client.ts","examples/sdk/08-remote-runtime.ts","examples/sdk/09-media-jobs.ts","examples/integrations/standalone-runtime-realm.ts"]} -->

# Choose a Runtime client

If you’re adding an AI feature to a desktop App, website or Android App, start with `shell.scope.client`. App Shell sets up the session. The same `NimiAppRuntimeClient` lets you submit a media job and check its status from these clients.

Use `@nimiplatform/sdk/runtime/remote` when you own the remote connection lifecycle. For an independently authorized backend or host, see the standalone client below.

## 1. Local and portable App client (`NimiAppRuntimeClient` / `NimiLocalAppClient`)

Ordinary Apps receive `shell.scope.client` (`NimiAppRuntimeClient`) from `@nimiplatform/app-shell`. Inside a native Desktop preload host, `createNimiClient({ localApp: { standardShell } })` produces the superset `NimiLocalAppClient`. Both expose the same core AI, AIConfig, Storage, Agents, Conversation, Embodiment, Activity, Integration, and Realm World/Persona APIs without exposing tokens, Runtime endpoints, or raw gRPC transports.

### Media Scenario Jobs and unified `inputs[]` contract

Long-running media tasks — image generation, ControlNet conditioning, reference-based editing, image/video upscaling, speech synthesis/transcription, and voice creation — run as durable asynchronous **Scenario Jobs** via `client.ai.scenarioJobs`.

First configure the capability route (or let the user select it in Nimi Center):

<<< ../../examples/sdk/09-media-jobs.ts#configure

When submitting media Jobs:

1. **Upload source bytes as Artifacts**: call `client.ai.artifacts.uploadStream({ body, mimeType })` and pass the returned `artifactId` rather than a local filesystem path.
2. **Use the unified `inputs[]` array** for all media references across capabilities:
   - **Source media** (`speech-transcribe`, `image-upscale`, `video-upscale`): `{ role: 'source', mediaKind: 'audio' | 'image' | 'video', ref: { artifactId } }`.
   - **ControlNet conditioning** (`image-generate`): `{ role: 'control', mediaKind: 'image', ref: { artifactId }, attributes: { controlType: 'canny', strength? } }`.
   - **Reference image editing** (`image-generate`): `{ role: 'reference', mediaKind: 'image', ref: { artifactId } }`.
3. **Persist IDs for recovery**: save `clientSubmissionId` before `submit` and save `jobId` afterward so you can reconcile across disconnects with `lookupSubmission` / `get`, cancel explicitly via `cancel(jobId, reason)`, and save large outputs via `client.storage.assets.adoptArtifact` — see [Streaming & Async Jobs](/runtime/streaming) for the full durable recovery contract.

See [Multimodal Media](/runtime/multimodal) and [Local Models](/runtime/local-models) for complete upload, ControlNet, reference-edit, speech, and artifact-adoption recipes.

## 2. Remote direct WebRTC client (Web and Android)

Remote Web and Android Apps connect directly to the signed-in user's primary Desktop Runtime over a Pion WebRTC data channel coordinated through Realm. Choose the `@nimiplatform/app-shell` entrypoint that matches your carrier:

- **Ordinary `web` and `managed-web` Apps**: import `@nimiplatform/app-shell` only. The shell runtime is injected automatically by `nimiAppVitePlugin()` in development and by Hosted Web in release; importing `@nimiplatform/app-shell/runtime` in these carriers is blocked at build time.
- **`native` Electron renderers and standalone self-hosted sites outside `nimi-app`**: import `@nimiplatform/app-shell/runtime` to register custom elements locally.
- **`mobile` Android Capacitor Apps**: import `@nimiplatform/app-shell/mobile`.

See [Connect a Web App](/start/connect-web-app) and [Connect an Android App](/start/connect-android-app) for setup details.

When integrating at the SDK layer directly, two subpaths cooperate:

- **`@nimiplatform/sdk/realm/runtime-client`**: handles PKCE login and official source confirmation (`prepareRuntimeClientLogin`, `completeRuntimeClientLogin`, `readRuntimeClientSource`) and produces a scoped `RuntimeClientSession`.
- **`@nimiplatform/sdk/runtime/remote`**: opens the direct WebRTC data channel (`connectRemoteRuntime(session, options)`) and returns a `RemoteRuntimeAppConnection` whose operation surfaces match `NimiAppRuntimeClient`.

### Official source login

<<< ../../examples/sdk/08-remote-runtime.ts#login

### Direct connection to primary Runtime

`connectRemoteRuntime` checks primary Runtime binding and presence, negotiates a direct WebRTC peer, and reports connection stages (`gathering`, `waiting-for-pc`, `awaiting-pc-approval`, `connecting`, `connected`, `closed`). Hold one active connection per session scope and close it when identity, source revision, or primary binding changes; see [Account & Session Auth](/runtime/account-and-session) for STUN-only networking and disconnect-grace behavior:

<<< ../../examples/sdk/08-remote-runtime.ts#connect

### Capability differences on remote connections

A standard remote App (`connection.role === 'app'`) shares the portable `NimiAppRuntimeClient` contract (`ai`, `aiConfig`, `storage`, `agents`, `agentWork`, `agentConfigure`, `conversation`, `embodiment`, `activity`, consumer `integration`, and `realm.{worldCore,personaCharacter}`). Runtime validates permissions on every RPC. Operations tied to the local PC host are intentionally omitted:

- `storage.assets.reveal` (opening the PC file explorer requires a native Host)
- `ai.videoSessions` and native-only `realm.chat` / `realm.realtime` / `agentRealtime` / `utopia`
- Remote PC App launching and host management operations (`official_manager` is a separately admitted source role and cannot be requested by an ordinary App)

If the registered App source includes `remote.tunnel`, `connectRemoteRuntime` can also open the secondary tunnel channel (`enableTunnel`) for admitted local HTTP/WebSocket forwarding; see [Web & Mobile Shipping](/ship/web-and-mobile).

## 3. Standalone and host Runtime client (`@nimiplatform/sdk/runtime`)

Authorized Node.js backend scripts, CLIs, and Desktop host processes construct a direct `Runtime` client via `createRuntime(options)` from `@nimiplatform/sdk/runtime` and bind AI text execution with `createNimiRuntimeAIModel` from `@nimiplatform/sdk/ai`:

<<< ../../examples/integrations/standalone-runtime-realm.ts#runtime-client

### Protected Desktop boundary

Importing `@nimiplatform/sdk/runtime` or passing an `appId` does **not** grant supervised Desktop App or host privileges. Calling Desktop-protected machine RPCs (such as `runtime.health()`) on an ordinary non-host `createRuntime()` client fails closed with `ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE`, and calling protected App RPCs over unauthenticated loopback gRPC fails closed with `PROTECTED_ORIGIN_ROLE_MISMATCH`:

<<< ../../examples/integrations/standalone-runtime-realm.ts#protected-boundary

### Host-only local environment client (`createNimiRuntimeLocalEnvironmentClient`)

Desktop Hosts (such as Nimi Home) with admitted protected transport access use `createNimiRuntimeLocalEnvironmentClient` from `@nimiplatform/sdk/runtime` to manage local machine assets and environment installation workflows:

- Inspecting Runtime-managed model assets, integrity verification results, and active download or dependency-job progress.
- Resolving environment installation plans (`mediaCodec` or capability/candidate Loadout plans), surfacing explicit user confirmation prompts, and triggering admitted cancel, retry, or repair actions.
- Reading device profiles and checking candidate Loadout revisions (re-reading state on revision conflict).

`NimiAppRuntimeClient` and `NimiLocalAppClient` do **not** expose local environment installation surfaces. Ordinary Apps must never build parallel model downloaders or probe local directories, Python virtualenvs, or engine ports; instead, report `AI_MODEL_NOT_READY` and direct users to prepare local assets in Nimi Home. A downloaded model asset alone never implies active AIConfig selection or inference admission.

## Source Basis

- [`.nimi/spec/sdks/client-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/client-core.authority.yaml)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`sdks/typescript/runtime/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/index.ts)
- [`sdks/typescript/runtime/remote.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote.ts)
- [`sdks/typescript/runtime/remote-app.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote-app.ts)
- [`sdks/typescript/runtime/runtime-local-environment-client.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/runtime-local-environment-client.ts)
- [`examples/sdk/08-remote-runtime.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/08-remote-runtime.ts)
- [`examples/sdk/09-media-jobs.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/09-media-jobs.ts)
- [`examples/integrations/standalone-runtime-realm.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/integrations/standalone-runtime-realm.ts)

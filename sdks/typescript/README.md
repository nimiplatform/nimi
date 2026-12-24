# @nimiplatform/sdk

Use the model a person selected in Nimi, stream a result into your interface and save it in your app. The same SDK also lets you [discover authorized operations](https://docs.nimi.ai/runtime/integrations), [invite a companion into a task](https://docs.nimi.ai/platform/agents) or check a long-running job.

[Get a first reply](https://docs.nimi.ai/start/create-an-app) · [Add Nimi to an existing project](https://docs.nimi.ai/build/#adopt) · [Explore the SDK recipes](https://github.com/nimiplatform/nimi/tree/main/examples/sdk)

## Installation

```bash
pnpm add @nimiplatform/sdk @nimiplatform/app-shell
```

Ordinary Nimi Apps pair `@nimiplatform/sdk` with [`@nimiplatform/app-shell`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md). For standalone Node.js processes talking directly to Runtime over gRPC, also install the optional peer dependency `@grpc/grpc-js`.

## App Integration (`@nimiplatform/app-shell`)

Across Managed Web, Native Desktop, Hosted Web, and Android Capacitor carriers, Apps obtain their scoped `NimiAppRuntimeClient` from [`@nimiplatform/app-shell`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md) instead of constructing credentials or transport connections directly:

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

const shell = await waitForNimiShell();

function getActiveClient(): NimiAppRuntimeClient | null {
  return shell.scope?.client ?? null;
}
```

- **Slot-addressed AI**: Declare semantic `ai_slots` (for example `main`) in `nimi.app.yaml`. Users pick local models, external executors or cloud services in Nimi Center (`shell.openCenter({ section: 'models', slotId: 'main' })`) or Nimi Home.
- **No secret custody in App code**: Provider keys, Realm tokens, and protected Runtime addresses stay in Runtime and the verified host carrier.
- **Scoped lifecycle**: Listen to `nimi:scope-change` and `nimi:revoked` on `shell` so your UI drops stale client references on disconnect or session revocation.
- **Host-level and standalone clients**: Native Electron hosts wrap the host bridge with `createNimiClient({ localApp })` from `@nimiplatform/sdk`. External daemons, CLIs, and tests construct `Runtime` (`@nimiplatform/sdk/runtime`) or `Realm` (`@nimiplatform/sdk/realm`) directly; Runtime rejects App-scoped operations from unverified gRPC origins.

## Quickstart

### Single-Turn Text Generation

Pass the connected client from the current scope, the text to summarize and an optional cancellation signal. The app declares a `main` slot for `text.generate`. The selection belongs in the call options.

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function summarize(client: NimiAppRuntimeClient, text: string, signal?: AbortSignal) {
  const response = await client.ai.scenario.execute({
    type: 'text-generate',
    messages: [{ role: 'user', text: `Summarize in two sentences:\n\n${text}` }],
  }, { selection: { slotId: 'main' }, signal });

  if (response.output.type !== 'text-generate') {
    throw new Error('Unexpected scenario output type.');
  }

  return response.output.items
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('');
}
```

### Streaming, Tools, and Structured Output

Bind `createNimiLocalAppTextModel` from `@nimiplatform/sdk/ai` for streaming turns, caller-owned tool loops, multimodal inputs, and JSON schema outputs:

```ts
import { createNimiLocalAppTextModel } from '@nimiplatform/sdk/ai';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function extractTasks(
  client: NimiAppRuntimeClient,
  note: string,
  signal: AbortSignal,
) {
  const model = createNimiLocalAppTextModel(client.ai, { slotId: 'main' });

  return model.generateText({
    messages: [{ role: 'user', content: [{ type: 'text', text: note }] }],
    responseFormat: { type: 'json-object' },
    signal,
  });
}
```

- **Caller-owned tool loops**: Your App executes tool handlers, appends matching `tool-result` items, preserves ordered `outputItems` as `turnItems` on the next step, and checks the finish reason before treating a response as complete.
- **Reasoning continuity**: Preserve `reasoning-continuity` items byte-for-byte in their original order across turns without decoding or displaying them.
- **Reasoning effort**: Where supported by the selected Runtime driver, `effort: 'model-default'` keeps `adaptive` or `required` activation while deferring intensity to the model default; omitting the reasoning config leaves the model's full default intact.
- **Vercel AI SDK 7**: Use [`@nimiplatform/sdk-adapter-vercel-ai`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/adapters/vercel-ai/README.md) if you want `generateText` / `streamText` from `ai@^7` backed by Nimi slots.

## Scenario Jobs, Media, and Protected Surfaces

### Async Scenario Jobs and Artifact Custody

Long-running tasks (image/video generation and upscaling, audio transcription and separation, voice creation, language annotation) run as asynchronous Scenario Jobs:

- **Submit and observe** — Save a stable `clientSubmissionId` before calling `client.ai.scenarioJobs.submit(...)`. If the response is lost, use `lookupSubmission(clientSubmissionId)`. Use `subscribe(jobId)` for progress and `get(jobId)` for authoritative status.
- **Cancel a job** — Call `client.ai.scenarioJobs.cancel(jobId)` and check the terminal state with `get(jobId)`. Stopping observation or canceling the subscription leaves the job running.
- **Adopt durable outputs**: Execution artifacts are temporary. Adopt completed files with `client.storage.assets.adoptArtifact({ artifactId, relativePath })` and use the normalized `relativePath` returned by Runtime.
- **Media jobs (`image.*`, `video.*`, `audio.*`, `voice.*`)**:
  - For `image.upscale` or `video.upscale`, pass one source in `inputs` with `role: 'source'`, the matching `mediaKind` and `ref: { artifactId }`. Use `scale: 2 | 4` with an optional `seed`, or `targetResolution` alone for supported video targets.
  - For `image.generate`, use `role: 'reference'` for ordinary image editing or `role: 'control'` with `attributes.controlType` for prepared control images. See the [media job examples](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/09-media-jobs.ts).
  - `audio.transcribe` returns `job.transcription` (`status: 'transcribed' | 'no-speech'`) and optional word/character timestamps when the selected resource supports alignment.
  - `audio.separate` returns `job.audioSeparation.vocalsArtifactId` and `job.audioSeparation.backgroundArtifactId` on the same source timeline. Adopt both outputs before presenting a complete pair.
  - `voice.create` supports reference audio or natural-language design; inspect `referenceAudioInput` on the selected resource for text requirements and verify synthesis route compatibility before calling `speech-synthesize` with `voiceRef: { type: 'voice-asset', id }`.
  - `text.annotate` returns token annotations with Unicode scalar offsets; `text.decide` scores choice and boolean hypotheses synchronously via `client.ai.scenario.execute({ type: 'text-decide', ... })`.

See the [SDK recipes](https://github.com/nimiplatform/nimi/tree/main/examples/sdk) and [Multimodal Guide](https://docs.nimi.ai/runtime/multimodal) for full input limits and recipes.

### Protected Conversation Quotation and Source Reads

For LocalAgent conversations, call `client.conversation.readMessage({ agentHandle, conversationAnchorId, messageId })` to prepare a quote or inspect a bounded message window (`window` and `readWatermark` are navigation data, not a live snapshot). Readable text messages return `quoteText` and `quoteFormat`; other message kinds return `null`. Submit quotes using only `sourceMessageId`, `quoteFormat`, and a half-open UTF-8 byte range—Runtime supplies the verified excerpt and author metadata.

## Public Subpaths

Choose the narrowest import for your task. See the `exports` field in `package.json` for the full list.

| Subpath | Purpose |
| :--- | :--- |
| `@nimiplatform/sdk` | Root entry point (`createNimiClient`, top-level client factories and re-exports) |
| `@nimiplatform/sdk/app` | Portable `NimiAppRuntimeClient`, `NimiLocalAppClient`, shell contracts, and App-scoped operations |
| `@nimiplatform/sdk/ai` | `NimiAiModel` interfaces, `createNimiLocalAppTextModel`, and AI artifact helpers |
| `@nimiplatform/sdk/contracts` | Shared message schemas, content parts, tool definitions, and capability contracts |
| `@nimiplatform/sdk/types` | Portable TypeScript types, error types (`isNimiError`, `ReasonCode`), and diagnostic structures |
| `@nimiplatform/sdk/testing` | Deterministic fake clients and test harnesses for App and SDK unit tests |
| `@nimiplatform/sdk/runtime` | Standalone `Runtime` client and scenario job runners for authorized processes |
| `@nimiplatform/sdk/runtime/remote` | Lean direct WebRTC remote Runtime connector (`connectRemoteRuntime`) without native host composition |
| `@nimiplatform/sdk/runtime/generated` | Generated Runtime V1 Protobuf message types and enums |
| `@nimiplatform/sdk/runtime/host` | Host-side Runtime transport helpers for native shells and supervisors |
| `@nimiplatform/sdk/runtime/wire-types` | Public wire enums and structures (for example `ImageControlType`) |
| `@nimiplatform/sdk/realm` | Standalone `Realm` HTTP/realtime client for identities, worlds, and characters |
| `@nimiplatform/sdk/realm/runtime-client` | Lean OAuth/PKCE runtime-client login helpers (`prepareRuntimeClientLogin`, `completeRuntimeClientLogin`) |
| `@nimiplatform/sdk/realm/generated` | Generated Realm OpenAPI schema types |
| `@nimiplatform/sdk/features/conversation` | Conversation domain client helpers |
| `@nimiplatform/sdk/features/generation` | Generation domain client helpers |
| `@nimiplatform/sdk/features/evaluation` | Evaluation domain client helpers |

Separate companion package:

- `@nimiplatform/sdk-adapter-vercel-ai`: [Vercel AI SDK 7 adapter](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/adapters/vercel-ai/README.md)

Note: `Runtime.health()` and `Runtime.ready()` require the admitted Desktop machine transport; standalone clients receive `SDK_RUNTIME_METHOD_UNAVAILABLE` before dispatch.

## Remote Primary Runtime Access

Admitted browser and mobile clients connect directly to the user's primary PC Runtime over WebRTC without starting a local Runtime or routing AI traffic through a relay:

- Use `@nimiplatform/sdk/realm/runtime-client` for `prepareRuntimeClientLogin` and `completeRuntimeClientLogin` (PKCE login through the official Nimi login flow). Keep the PKCE transaction in the initiating user's session, bind your own user context if your site has separate accounts, and call `session.end()` on sign-out, account switch, or unlink.
- Use `@nimiplatform/sdk/runtime/remote` for `connectRemoteRuntime(session)`. It discovers the account's primary Runtime binding and opens a direct WebRTC DataChannel (`connection.close()` ends only that connection, not the PC Runtime).
- Browser WebRTC is built in. Native mobile shells pass `RuntimePeerFactory` and `RuntimeDataChannel` implementations—peer adapters transport bytes only and cannot grant permissions.
- Ordinary remote connections expose `RemoteRuntimeAppConnection` (AI execution, App AIConfig, managed storage, LocalAgent operations, admitted activity operations, and scoped `realm.data` WorldCore/PersonaCharacter operations). Qualified `official_manager` clients receive the bounded `management` client.
- Media inputs use inline content or App-owned artifacts (raw external media URLs are not fetched by the PC Runtime). Remote asset writes stream within Runtime-issued credits without upload resumption, and failed live streams or unanswered business requests are never replayed automatically.

See the reference web implementation at [`examples/remote-runtime-web`](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web) and the [Remote Clients Guide](https://docs.nimi.ai/start/connect-web-app).

## Development & Verification

From the repository root:

```bash
pnpm --filter @nimiplatform/sdk build
pnpm --filter @nimiplatform/sdk lint
pnpm --filter @nimiplatform/sdk test
```

## Documentation & License

- Platform docs: [https://docs.nimi.ai](https://docs.nimi.ai)
- Repository: [https://github.com/nimiplatform/nimi](https://github.com/nimiplatform/nimi)
- License: [Apache-2.0](https://github.com/nimiplatform/nimi/blob/main/licenses/Apache-2.0.txt)

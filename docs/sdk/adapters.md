<!-- nimi-docs: {"authority":["rule.nimi.sdks.feature-clients.r005"],"sources":["sdks/typescript/adapters/vercel-ai/package.json","sdks/typescript/adapters/vercel-ai/index.ts","examples/sdk/04-vercel-ai-sdk.ts"]} -->

# Use Nimi with Vercel AI SDK 7

Keep your `generateText`, `streamText` and tool callbacks. Create the model from the current Nimi App client and pass it to the Vercel call. The user can switch compatible models in Nimi Center while your App keeps its interface and workflow.

## Connect the adapter

Use [App Shell](/build/app-shell) to get a connected client, then bind the text slot your App declares in `nimi.app.yaml`. Runtime checks access, selects the route and keeps provider credentials. The adapter is a separate package with these peer requirements.

| Package | Version / Peer Range |
| --- | --- |
| `@nimiplatform/sdk-adapter-vercel-ai` | `0.10.0` |
| `@nimiplatform/sdk` (peer) | `^0.26.0` |
| `ai` (peer) | `^7.0.0` |
| `@ai-sdk/provider` (peer) | `^4.0.0` |

This adapter returns a `LanguageModelV4` instance and does not target AI SDK 6. Check [Environment Setup](/start/install) to keep SDK, App Shell, and adapter versions aligned.

### Single-Turn Generation in a Nimi App

Pass `shell.scope.client.ai` (from `@nimiplatform/app-shell`) and an optional `slotId` to `createNimiLocalAppVercelLanguageModel`. The adapter wraps `createNimiLocalAppTextModel` and automatically prepares local media attachments through Runtime before dispatch:

<<< ../../examples/sdk/04-vercel-ai-sdk.ts#generate

### Streaming Text

Pass `executionMode: 'stream'` when driving `streamText` and wire an `AbortSignal` so stopping the UI cancels the underlying Runtime stream:

<<< ../../examples/sdk/04-vercel-ai-sdk.ts#stream

### Multi-Step Caller-Owned Tools

Use Vercel AI SDK 7's `tool`, `jsonSchema`, and `stopWhen: isStepCount(...)` to orchestrate multi-step tool execution inside the App while Runtime executes each model turn:

<<< ../../examples/sdk/04-vercel-ai-sdk.ts#tools

### Wrapping Any `NimiAiModel` (`createNimiVercelLanguageModel`)

For standalone Node.js integrations (`createNimiRuntimeAIModel` from `@nimiplatform/sdk/ai`) or unit tests (`createNimiMockModel` from `@nimiplatform/sdk/testing`), wrap any `NimiAiModel` directly:

This unit test supplies a mock response. To verify delivery to a real model, run the earlier App example with a configured slot.

```ts
import { generateText } from 'ai';
import { createNimiVercelLanguageModel } from '@nimiplatform/sdk-adapter-vercel-ai';
import { createNimiMockModel } from '@nimiplatform/sdk/testing';

const model = createNimiVercelLanguageModel({
  model: createNimiMockModel({ text: 'Verified adapter response.' }),
});

const { text } = await generateText({ model, prompt: 'Ping' });
```

## Error Contract & Media URL Boundaries

- **Unsupported features fail closed**: When a Vercel AI SDK call requests a feature that Nimi does not map onto Runtime (for example, calling `doStream` on a `NimiAiModel` without `streamText`, or passing unsupported provider options), the adapter throws `NimiVercelAiUnsupportedFeatureError` with `code: 'SDK_ADAPTER_FEATURE_UNSUPPORTED'` (`NIMI_VERCEL_AI_UNSUPPORTED_FEATURE_CODE`) and `feature` identifying the rejected surface.
- **No silent client-side HTTP downloads**: `createNimiLocalAppVercelLanguageModel` declares catch-all `supportedUrls` so the Vercel AI SDK passes URLs straight to Nimi's validation boundary rather than downloading plaintext `http://` URLs client-side. Nimi's input boundary then explicitly rejects plaintext `http://` before execution.
- **Runtime prerequisites still apply**: The adapter does not inject credentials, skip `AIConfig` slot resolution, or bypass `runtime.consume` authorization. Runtime errors surface as typed `NimiError` instances; inspect them with `isNimiError` / `extractNimiErrorFields` (see [Transport, Errors & Testing](/sdk/transport-and-error)).

## Other Frameworks

`@nimiplatform/sdk-adapter-vercel-ai` is the only maintained framework adapter in this repository. The retired `@nimiplatform/sdk/ai-provider` subpath and earlier source adapters (`langgraph`, `llamaindex`, `next`, `openai-compatible`, `react`, `mastra`) have been removed. Applications using other frameworks should consume `createNimiLocalAppTextModel` (`@nimiplatform/sdk/ai`) or `client.ai` directly.

## Source Basis

- [`sdks/typescript/adapters/vercel-ai/package.json`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/adapters/vercel-ai/package.json)
- [`sdks/typescript/adapters/vercel-ai/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/adapters/vercel-ai/index.ts)
- [`sdks/typescript/adapters/vercel-ai/README.md`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/adapters/vercel-ai/README.md)
- [`examples/sdk/04-vercel-ai-sdk.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/04-vercel-ai-sdk.ts)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)
- [`.nimi/spec/sdks/client-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/client-core.authority.yaml)

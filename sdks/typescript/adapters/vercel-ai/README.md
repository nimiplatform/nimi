# @nimiplatform/sdk-adapter-vercel-ai

Let users choose a model in Nimi Center. Keep Vercel AI SDK 7’s `generateText`, `streamText`, UI message streams and your tool handlers. Nimi manages model selection, credentials and the connection to Runtime.

## Installation & Peer Requirements

```bash
pnpm add @nimiplatform/sdk-adapter-vercel-ai @nimiplatform/sdk "ai@^7" "@ai-sdk/provider@^4"
```

- Requires `ai@^7`, `@ai-sdk/provider@^4` (`LanguageModelV4`), and a matching `@nimiplatform/sdk` version (see `peerDependencies` in `package.json`).
- Ordinary Nimi Apps also install [`@nimiplatform/app-shell`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md) to obtain their scoped runtime client.

## Usage in a Nimi App

In a connected app with a `main` text slot, pass your messages, tools and cancellation signal to this function. The response carries a UI message stream. For an example that consumes text directly, see [streamSummary](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/04-vercel-ai-sdk.ts).

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';
import { createNimiLocalAppVercelLanguageModel } from '@nimiplatform/sdk-adapter-vercel-ai';
import { convertToModelMessages, isStepCount, streamText, type ToolSet, type UIMessage } from 'ai';

export async function reply(uiMessages: UIMessage[], callerTools: ToolSet, abortSignal: AbortSignal) {
  const shell = await waitForNimiShell();
  const client = shell.scope?.client;
  if (!client) {
    throw new Error('Nimi Runtime is not connected.');
  }

  const model = createNimiLocalAppVercelLanguageModel({
    ai: client.ai,
    slotId: 'main',
    executionMode: 'stream',
  });

  const result = streamText({
    model,
    messages: await convertToModelMessages(uiMessages),
    tools: callerTools,
    stopWhen: isStepCount(5),
    abortSignal,
  });

  return result.toUIMessageStreamResponse();
}
```

- Pass `slotId` to select a slot. To require the same configuration revision throughout a tool loop, pass `selection: { slotId, expectedRevision }` with the revision you read from App AIConfig. A changed revision causes a conflict.
- A generic `NimiAiModel` can also be wrapped via `createNimiVercelLanguageModel({ model })`; ordinary Nimi Apps should use `createNimiLocalAppVercelLanguageModel`.

## Upgrading to AI SDK 7

When migrating from AI SDK 6 to `ai@^7` and `@ai-sdk/provider@^4`:

- Replace `stepCountIs` with `isStepCount`, `onFinish` with `onEnd`, and `onStepFinish` with `onStepEnd`.
- `result.usage` sums all steps; read `result.steps.at(-1)?.usage` for the final step.
- Request/response bodies require `experimental_include: { requestBody: true, responseBody: true }`.
- Direct provider calls use V4 tagged file data; provider file references fail closed.
- Reasoning effort maps to typed Nimi controls and depends on the selected Runtime driver.

## Execution Semantics

### Execution Modes (`stream` vs. `sync`)

Select `executionMode` explicitly for the task (this chooses the admitted execution mode, not a provider or model):

- **`stream` (default):** Streams incremental Runtime events.
- **`sync`:** Uses protected Scenario execution and delivers the ordered result to the framework once complete. Consuming it through Vercel's `streamText` UI helpers does not switch the underlying Runtime call to streaming.

Both modes preserve cancellation and opaque continuity without silently retrying in the other mode.

### Tool Execution & Output Guarantees

Your App owns tool handlers, user approval, file operations, and state. The adapter emits tool calls only after the Nimi step completes with successful terminal evidence, so failed or interrupted model steps cannot trigger tool callbacks. Text rendered before terminal completion remains partial, and malformed output fails explicitly rather than synthesizing a fallback value.

### Image, Audio, Video and PDF Attachments

- Supply images, WAV (`audio/wav`), MP3 (`audio/mpeg`), MP4 (`video/mp4`) and PDF files as bytes. The adapter decodes base64 payloads when needed and calls `ai.artifacts.uploadStream`. Upload limits depend on the media type. The selected model must support the input.
- PDF input requires a text model declaring `input.pdf` and `application/pdf` media type. Only images may be passed by HTTPS URL (plaintext `http://` URLs are rejected).
- Persist original files or App storage references in your own conversation history—Runtime artifact references are temporary and are not cached across sessions.

### Conversation History & Continuity

Preserve full UI message `parts`, including text `providerMetadata` and tool `callProviderMetadata`:

- The adapter uses versioned `providerMetadata.nimi` to carry opaque continuity items in exact transcript order. Its base64 payload is never display reasoning.
- `convertToModelMessages` restores the canonical ordered transcript; do not flatten messages into plain text or strip provider metadata during serialization.
- Caller tool results retain their call IDs, tool names, and values without replaying duplicated call metadata. Invalid or unsupported metadata fails explicitly.

## Supported Scope & Boundaries

- **Supported:** Function tools, caller-owned tool loops, structured response formats, reasoning summaries where permitted, and supported multimodal inputs through Nimi capability contracts.
- **Rejected:** Provider-owned tools/approvals, arbitrary provider options or custom HTTP headers, raw reasoning payloads, media output generation, and unconditional provider-specific `maxOutputTokens` overrides.
- Token usage remains unknown when the backing Runtime client does not report it.

## Development & Verification

From the repository root:

```bash
pnpm --filter @nimiplatform/sdk-adapter-vercel-ai build
pnpm --filter @nimiplatform/sdk-adapter-vercel-ai lint
pnpm --filter @nimiplatform/sdk-adapter-vercel-ai test
pnpm --filter @nimiplatform/sdk-adapter-vercel-ai test:upstream
```

## Documentation & License

- SDK reference: [`@nimiplatform/sdk`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/README.md)
- Runnable recipe: [`examples/sdk/04-vercel-ai-sdk.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/04-vercel-ai-sdk.ts)
- Platform docs: [https://docs.nimi.ai](https://docs.nimi.ai)
- License: [Apache-2.0](https://github.com/nimiplatform/nimi/blob/main/licenses/Apache-2.0.txt)

<!-- nimi-docs: {"authority":["rule.nimi.sdks.feature-clients.local-app-text-behaviors"],"sources":["examples/sdk/10-tools-and-structured.ts","examples/sdk/11-embeddings-rerank-decide.ts","sdks/typescript/core/ai/local-app-model.ts","sdks/typescript/core/app/local-app-runtime-platform-ai.ts"]} -->

# Get structured answers and call your tools

A reading App might need a list of keywords, the most relevant paragraph or a request to save a note. Choose the response that fits the next action.

| Goal | Use |
| --- | --- |
| Populate a form or extract a record | A JSON Schema and App-side validation |
| Let a model request an action | A function tool. Your App checks permission, runs the action and returns the result. |
| Find and rank passages | `text-embed` for indexing and `text-rerank` for candidate ordering |
| Choose among known options | `text-decide` for a bounded choice |

These examples use the [App client](/sdk/first-ai-call). To call a service or another App with the user’s permission, see [Integrations](/runtime/integrations).

## Structured JSON Schema Output

Use `createNimiLocalAppTextModel` from `@nimiplatform/sdk/ai` with `responseFormat: { type: 'json-schema', name, strict: true, schema }` to request schema-constrained JSON from Runtime.

Runtime enforces structured-output compatibility with the selected model and fails closed if the target cannot satisfy the contract. Always parse and validate the returned JSON at your App boundary before mutating App state:

<<< ../../examples/sdk/10-tools-and-structured.ts#structured-output

Supported `responseFormat.type` values on `NimiGenerateTextRequest` are `'text'`, `'json-object'`, and `'json-schema'`.

## Caller-Owned Multi-Step Tool Loops & Reasoning Continuity

Runtime never executes App business tools on your behalf. When you pass function declarations (`NimiFunctionTool[]`) in `tools`, Runtime forwards the declarations to the model and returns structured `tool-call` items when the model requests a call (`finishReason === 'tool-calls'`).

Your App owns:

- **Execution and approval policy**: run the matching handler locally, enforce any user confirmation, and cap iterations (`maxSteps`).
- **Ordered transcript replay**: append the exact ordered `result.outputItems` from the assistant turn — including any opaque `reasoning-continuity` carrier emitted by reasoning models — as `turnItems` on the assistant message before appending the `role: 'tool'` `tool-result` message. Dropping `reasoning-continuity` items breaks multi-step reasoning replay on providers that require signed thinking blocks.
- **Error reporting back to the model**: surface unknown tools or handler failures as `tool-result` entries with `isError: true` rather than fabricating synthetic model output.

<<< ../../examples/sdk/10-tools-and-structured.ts#tool-loop

> [!NOTE]
> `createNimiLocalAppTextModel` rejects provider-managed tools (`tool.type === 'provider'`) and internal-visibility tool metadata (`visibility === 'internal'`) at the SDK boundary. If you want an external framework to orchestrate the step loop while keeping Nimi routing, see [Framework Adapters](/sdk/adapters).

## Synchronous Non-Chat Text Primitives

For retrieval, ranking, and structured classification that do not need conversational streaming, call `client.ai.scenario.execute` directly. Each primitive maps to its own capability contract (`text.embed`, `text.rerank`, `text.generate` / `text.decide`) and can be addressed to a dedicated AI slot via `selection: { slotId }`.

### Embeddings (`text-embed`)

Generate dense vectors for document indexing or query lookup (models that support image embeddings also accept `imageArtifactIds` instead of `inputs`). Store the returned `spaceId` alongside your vectors so you never mix embeddings produced by incompatible model spaces:

<<< ../../examples/sdk/11-embeddings-rerank-decide.ts#embed

### Relevance Reranking (`text-rerank`)

Score and reorder candidate passages against a query:

<<< ../../examples/sdk/11-embeddings-rerank-decide.ts#rerank

### Calibrated Decisions (`text-decide`)

Evaluate one or more structured questions (`choice`, `boolean`, or calibrated scoring) over an input state without brittle free-text prompt parsing:

<<< ../../examples/sdk/11-embeddings-rerank-decide.ts#decide

## Choosing Between `createNimiLocalAppTextModel` and `scenario.execute`

| Use Case | Recommended Surface | Why |
| --- | --- | --- |
| Streaming chat, multi-step tool loops, JSON Schema output | `createNimiLocalAppTextModel(client.ai, { slotId })` | Normalizes `NimiMessage` / `turnItems`, handles `AbortSignal` + stream cleanup, and preserves ordered `outputItems` and `reasoning-continuity`. |
| Single-turn text without streaming | `client.ai.scenario.execute({ type: 'text-generate', ... })` | Minimal request/response shape with direct access to `traceId`, `usage`, and `finishReason`. |
| Embeddings, reranking, structured decisions | `client.ai.scenario.execute({ type: 'text-embed' \| 'text-rerank' \| 'text-decide', ... })` | Dedicated typed request and response unions outside conversational turns. |
| Long-running text annotation or media synthesis | `client.ai.scenarioJobs.submit(...)` | Durable Job ID, `clientSubmissionId` recovery, progress subscription, and explicit cancellation; see [Runtime Client](/sdk/runtime-client). |

## Source Basis

- [`examples/sdk/10-tools-and-structured.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/10-tools-and-structured.ts)
- [`examples/sdk/11-embeddings-rerank-decide.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/11-embeddings-rerank-decide.ts)
- [`sdks/typescript/core/ai/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/index.ts)
- [`sdks/typescript/core/ai/local-app-model.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/local-app-model.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-ai.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-ai.ts)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)

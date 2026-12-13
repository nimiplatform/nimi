<!-- nimi-docs: {"authority":["rule.nimi.runtime.ai-provider.text-content-rules","rule.nimi.runtime.ai-provider.text-content-boundaries","rule.nimi.runtime.ai-provider.text-content-history"],"sources":["runtime/internal/riskcontrol/detector.go","runtime/internal/services/ai/text_risk_checks.go","runtime/internal/services/ai/local_text_execution.go","runtime/internal/services/ai/external_sync_stream.go"]} -->

# Handle a blocked outbound text request

A user pastes a configuration file into your editor and asks for a summary. If `text.generate` would send recognized credentials off the PC, Runtime can stop it with `AI_CONTENT_FILTER_BLOCKED`. Keep the draft and let the user remove the sensitive part before trying again.

Runtime runs these specific checks on the device, without an external scanner or App setup. Other secrets may go undetected, so explain where the text will go before the user submits it.

## Execution scope: `ScopeLocal` vs. `ScopeOutbound`

Content blocking is strictly scoped to whether text leaves the local machine (`runtime/internal/riskcontrol/detector.go`, `runtime/internal/services/ai/local_text_execution.go`, `external_sync_stream.go`):

| Execution Route | Risk Scope | PEM / PAT Blocking Behavior |
| --- | --- | --- |
| **Managed Local Loadout** (`llama.cpp` on device) | `ScopeLocal` | **Exempt** — local developer analysis of keys/tokens is never hard-blocked. |
| **Same-Host External Executor** (`EXTERNAL_EXECUTOR_LOCALITY_SAME_HOST`, e.g. local Ollama on `127.0.0.1`) | `ScopeLocal` | **Exempt** — traffic stays on the same machine. |
| **Cloud Connector** (any remote provider) | `ScopeOutbound` | **Hard-blocked** with gRPC `FailedPrecondition` / `AI_CONTENT_FILTER_BLOCKED`. |
| **LAN or Cloud External Executor** (`LOCALITY_LAN` / `LOCALITY_CLOUD`) | `ScopeOutbound` | **Hard-blocked** with gRPC `FailedPrecondition` / `AI_CONTENT_FILTER_BLOCKED`. |

`ScopeLocal` exemption applies to Runtime's outbound PEM/PAT content checks only; it does not grant App permissions or bypass existing authentication, storage isolation, or Cognition intake filters.

## Checked credential patterns

Outbound `text.generate` inspection (`SYNC` and `STREAM`, including `RuntimeAgent` turns that execute over outbound `text.generate`) applies two deterministic parser rules:

| `rule_id` | Exact Match Condition | Inspection Mode |
| --- | --- | --- |
| `pem-private-key` | Complete, unencrypted PEM blocks of type `PRIVATE KEY`, `RSA PRIVATE KEY`, or `EC PRIVATE KEY` whose body parses as PKCS#8, PKCS#1, or SEC1 (`x509.Parse*PrivateKey`) | Naturally complete values only (streams never buffer whole keys) |
| `github-classic-pat` | Exactly `ghp_` followed by 36 ASCII alphanumeric characters (`[A-Za-z0-9]`), bounded on both sides by value ends or non-identifier bytes (ASCII letters, digits, `_`, and non-ASCII bytes continue an identifier) | Complete values and bounded 40-byte incremental stream state |

For `JSON_OBJECT` and `JSON_SCHEMA` outputs whose final text is valid JSON, Runtime also inspects every decoded string value in document order (including repeated object members), excluding object member names.

What does **not** independently trigger refusal: standalone PEM headers, public keys, certificates, encrypted/OpenSSH keys, placeholders (`password: <redacted>`), hashes, credential IDs, generic `Bearer` text, entropy heuristics, or prompt-injection phrases. A match proves syntactic format only—never that a credential is live or authorized. Raw image/audio/video bytes and capabilities outside `text.generate` are not inspected.

## Checked stages and streaming boundaries

| `failure_stage` | Checked Content (`content_part`) | Behavior on Match |
| --- | --- | --- |
| `input` | `system`, `message`, `message_part` (including visible image/audio/video URLs and artifact display names), `history`, `tool_name`, `tool_arguments`, `tool_result`, `tool_definition`, `tool_schema`, `text_options`, `response_schema` | Rejected **before** upstream dispatch, media materialization, request-body capture, or Job creation. Returns a direct call error with no Job or stream `failed` event. |
| `output` | `text`, `text_item` (generated deltas and visible reasoning summaries), `tool_name`, `tool_arguments` (decoded JSON strings) | Stops undelivered output immediately without flushing buffered chunks and reports terminal failure through the existing stream/Job failure path. Already delivered stream chunks cannot be recalled. |

Runtime adds no extra delays, whole-step buffering, retries, or silent route changes. Real cancellation, deadlines, permission loss, Runtime shutdown, and transport failures retain their original error codes and priority.

## Refusal contract and error handling in your App

On a confirmed outbound match, Runtime returns gRPC `FailedPrecondition` with:

- **Reason code:** `AI_CONTENT_FILTER_BLOCKED` (projected as `'ai-content-filter-blocked'` on the protected App stream/error carrier).
- **Action hint:** `provide_redacted_content_or_change_context` (`retryable: false`).
- **Fixed diagnostic metadata:** `rule_id`, `failure_stage`, and `content_part` (Runtime constants only—matched secret bytes are never logged or returned).

Handle refusals by branching on typed reason codes, showing a visible non-modal notice, keeping the user's draft intact for editing, and **never** executing tool calls from a failed model batch or silently retrying/switching routes:

```ts
import type { NimiAppRuntimeClient, NimiLocalAppToolCall } from '@nimiplatform/sdk/app';
import { createNimiError, extractNimiErrorFields } from '@nimiplatform/sdk/types';

function isContentFilterBlocked(reasonCode: string | undefined): boolean {
  return (
    reasonCode === 'AI_CONTENT_FILTER_BLOCKED' ||
    reasonCode === 'ai-content-filter-blocked'
  );
}

export async function runOutboundTextTurn(
  client: NimiAppRuntimeClient,
  prompt: string,
  onDelta: (text: string) => void,
  onNotice: (message: string) => void,
): Promise<{ readonly blocked: true } | { readonly blocked: false; readonly pendingTools: readonly NimiLocalAppToolCall[] }> {
  try {
    const stream = await client.ai.text.streamTurn({
      messages: [{ role: 'user', text: prompt }],
    });

    const pendingTools: NimiLocalAppToolCall[] = [];
    try {
      for await (const event of stream) {
        if (event.type === 'delta') {
          onDelta(event.text);
        } else if (event.type === 'tool-call') {
          // Buffer tool calls until turn completion; never run tools from a failed batch.
          pendingTools.push(event.toolCall);
        } else if (event.type === 'failed') {
          pendingTools.length = 0;
          if (isContentFilterBlocked(event.reasonCode)) {
            onNotice(
              'Outbound content check blocked this response. Review or redact restricted keys/tokens in your input or context before sending again.',
            );
            return { blocked: true };
          }
          throw createNimiError({
            message: `Text turn failed: ${event.reasonCode}`,
            code: event.reasonCode,
            reasonCode: event.reasonCode,
            actionHint: event.actionHint,
            traceId: event.traceId,
            source: 'runtime',
            interruption: event.interruption,
            retryable: event.interruption?.resubmitDisposition === 'caller-may-resubmit',
          });
        } else if (event.type === 'completed') {
          return { blocked: false, pendingTools };
        }
      }
      pendingTools.length = 0;
      throw new Error('Text turn ended without a completed event.');
    } finally {
      await stream.cancel();
    }
  } catch (error) {
    const { reasonCode } = extractNimiErrorFields(error);
    if (isContentFilterBlocked(reasonCode)) {
      // Preserve the user's draft in the UI; do not auto-retry or switch routes.
      onNotice(
        'Outbound content check blocked this request before dispatch. Redact the matched private key or token and try again.',
      );
      return { blocked: true };
    }
    throw error;
  }
}
```

In Nimi Home and `@nimiplatform/app-shell` / Kit shells, a blocked call renders a single non-modal notice while preserving both the App's original failure result and the user's editable draft.

## History preservation and conversation context recovery

Runtime never rewrites, deletes, or silently omits stored conversation history after a refusal:

- Existing transcripts remain readable under their owner.
- Because selected history and summaries re-enter outbound `text.generate` requests on subsequent turns, an unredacted key or token left in selected context will block follow-up outbound prompts until removed from the active model-input window.
- **App-managed history:** Let users edit or trim their input/context before resending.
- **`LocalAgent` persistent conversation:** Reopening an Agent conversation reuses its single anchor and does not reset history. With `agent.configure` access, users (or Agent Center) can call `client.agentConfigure.conversationContext.update` to move `firstTurnSequence` forward and optionally set `omitSupplementalContext: true`—keeping older turns readable in the transcript while excluding them from future outbound prompts. Updating context requires the current `expectedContextRevision` and fails if the Agent is busy.

## Related documentation

- [Cloud Connectors & External Executors](/runtime/connectors-and-providers)
- [LocalAgents, Presentation & Cognition Memory](/runtime/agents-and-memory)
- [Transport, Retries & Error Handling](/sdk/transport-and-error)

## Source Basis

- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`.nimi/spec/runtime/security-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/security-core.authority.yaml)
- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`runtime/internal/riskcontrol/detector.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/riskcontrol/detector.go)
- [`runtime/internal/services/ai/text_risk_checks.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/ai/text_risk_checks.go)
- [`runtime/internal/services/ai/local_text_execution.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/ai/local_text_execution.go)
- [`runtime/internal/services/ai/external_sync_stream.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/ai/external_sync_stream.go)

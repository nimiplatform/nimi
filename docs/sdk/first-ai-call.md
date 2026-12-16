<!-- nimi-docs: {"authority":["rule.nimi.sdks.feature-clients.local-app-text-behaviors"],"sources":["app-tools/templates/default-starter/src/main.ts","examples/sdk/01-first-call.ts","examples/sdk/02-streaming.ts","examples/sdk/advanced/raw-stream-turn.ts","sdks/typescript/core/ai/local-app-model.ts"]} -->

# Get a response and stream text

Connect a text box to the user’s selected model. For a **single reply**, call `client.ai.scenario.execute`. For a **live preview with a Stop button**, use `createNimiLocalAppTextModel`.

If you want a running project first, [launch the starter](/start/create-an-app). The snippets below belong inside that App. Its `nimi.app.yaml` needs `runtime.consume` and a `text.generate` slot named `main`. App Shell connects to Runtime, which selects the configured local, external or cloud model.

## 1. Get the current client

Wait for `<nimi-shell>` and check the active session and slot. If setup is incomplete, open Nimi Center and return control to the user.

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function getReadyClient(): Promise<NimiAppRuntimeClient | null> {
  const shell = await waitForNimiShell();
  if (!shell.scope) {
    shell.openCenter({ section: 'account' });
    return null;
  }
  const slot = shell.getSlotState('main');
  if (!slot || slot.source === 'unset' ||
      !['local-configured', 'cloud-configured', 'external-configured'].includes(slot.posture)) {
    shell.openCenter({ section: 'models', slotId: 'main' });
    return null;
  }

  return shell.scope.client;
}
```

If `getReadyClient()` returns `null`, wait for the user to finish setup and submit again. A selected model can still fail to run. Pass `shell.scope.signal` (or combine it with a user Stop button via `AbortSignal.any([shell.scope.signal, stopController.signal])`) so in-flight requests abort automatically on account switch or session revocation. On `nimi:scope-change`, `nimi:slot-change` or `nimi:revoked`, refresh the UI and discard results from the previous session. See [App Shell](/build/app-shell).

## 2. Single-turn synchronous text generation

For a single non-streaming response, call `client.ai.scenario.execute` with `{ type: 'text-generate', messages }`. Pass an optional `selection: { slotId }`, `signal`, or `timeoutMs` in the second argument. Start with `answerWithMetadata` when you need `finishReason`, `usage`, or `traceId`:

<<< ../../examples/sdk/01-first-call.ts#call-options

Then wrap it in a minimal `answer` helper (or see the [complete TypeScript recipe](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/01-first-call.ts)) and call `answer(client, 'Summarize this note: Move the review to Friday.', 'main')`:

<<< ../../examples/sdk/01-first-call.ts#first-call

## 3. Streaming text and cancellation (recommended)

For interactive UIs, bind `client.ai` with `createNimiLocalAppTextModel` from `@nimiplatform/sdk/ai`. It wraps `client.ai.text.streamTurn` and handles `AbortSignal` wiring, stream cancellation, cleanup error merging, and typed Runtime error normalization automatically.

Stream deltas are partial output only — treat the response as complete only after observing the terminal `done` event:

<<< ../../examples/sdk/02-streaming.ts#stream-answer

Wire user-initiated stop controls directly to an `AbortController`:

<<< ../../examples/sdk/02-streaming.ts#stream-with-abort

`createNimiLocalAppTextModel` also accepts `executionMode: 'sync'` when you want the same `NimiAiModel` interface backed by a single `client.ai.scenario.execute` call, or `routePolicy: 'local-only'` when an operation must refuse non-local targets.

## 4. Low-level direct `streamTurn` handling

Prefer `createNimiLocalAppTextModel` for ordinary Apps. When you consume `client.ai.text.streamTurn` directly — for example, to inspect raw Runtime turn events — enforce three invariants:

1. Check `signal?.throwIfAborted()` before opening the stream, immediately after the host resolves the handle, and on every buffered event.
2. Call `stream.cancel()` exactly once in `finally` regardless of normal completion, user abort, or error.
3. Preserve the primary `NimiError` (including `interruption.resubmitDisposition` and `traceId`) if `stream.cancel()` also fails during cleanup.

<<< ../../examples/sdk/advanced/raw-stream-turn.ts#raw-stream-turn

## 5. Quick diagnostics

Inspect `NimiError` fields (`reasonCode`, `actionHint`, `traceId`, `interruption`) rather than matching raw message text. See [Transport, Errors & Testing](/sdk/transport-and-error) for full classification helpers.

| Symptom / Reason Code | Root Cause | Resolution |
| --- | --- | --- |
| `AI_CONFIG_NOT_FOUND` (or unset slot in `shell.getSlotState('main')`) | No model or route has been selected for the target slot (`main` by default) in Nimi Center. | Open Nimi Center (`shell.openCenter({ section: 'models', slotId: 'main' })`) so the user can bind a Local Loadout, Local Service, or Cloud model. |
| `AI_LOADOUT_NOT_CONFIGURED` | The host's local Loadout assembly or main local model target is incomplete on the PC (or no valid local loadout is configured for the selected slot). | Open Nimi Center to choose a configured route, or finish setting up the Local Loadout and model target in Desktop Home. |
| `AI_MODEL_NOT_READY` or `AI_CONNECTOR_CREDENTIAL_MISSING` | Selected local model assets are not prepared in Home, or the cloud connector lacks credentials. | Direct the user to Nimi Home to finish local model preparation or update connector credentials. |
| `LOCAL_APP_OPERATION_UNAVAILABLE` | The App's active manifest declaration generation does not cover `runtime.consume` (or the invoked domain). | Add `runtime.consume` to `app_access` in `nimi.app.yaml`, re-run `sync` and `check`, re-register or update the App, and establish a fresh session (`app_access` is declaration-derived, not a per-item toggle in Home). |
| `LOCAL_APP_SESSION_REVOKED` or `LOCAL_APP_ACCESS_DENIED` | The protected session expired, was revoked/stale after a registration or account change, or failed caller assertion (or a remote source was paused in PC Home). | Reconnect in Nimi Center to obtain a fresh session, or check remote source status in PC Home **Connections & Access**. |
| `RUNTIME_UNAVAILABLE` or `SDK_RUNTIME_REMOTE_UNAVAILABLE` | Local Runtime daemon is stopped, or the direct remote WebRTC connection dropped. Note that `classifyOfflineError(err)` returns `'runtime'` for `RUNTIME_UNAVAILABLE`, but returns `null` for `SDK_RUNTIME_REMOTE_UNAVAILABLE`. | Check both `shell.snapshot.runtime.status` and the exact `reasonCode` (`RUNTIME_UNAVAILABLE` / `SDK_RUNTIME_REMOTE_UNAVAILABLE`), then prompt the user to start Nimi Home or reconnect; see [Troubleshooting](/start/troubleshooting). |
| `AI_CONTENT_FILTER_BLOCKED` | Outbound cloud request triggered Runtime's content filter. | Inspect the diagnostic details and ask the user to revise input; see [AI Risk Control](/runtime/ai-risk-control). |

## Next steps

- [Tools, Structured Output & Text Primitives](/sdk/tools-and-structured) — Add JSON Schema output, caller-owned tools, embeddings, reranking, and `text-decide`.
- [AI Config Surface](/sdk/ai-config-surface) — Manage named slots, Account Default seeding, and `LOCAL_ONLY` policies.
- [Framework Adapters](/sdk/adapters) — Plug `client.ai` into Vercel AI SDK 7.
- [Kit UI](/build/kit-ui) — Compose shared chat, media, and platform UI primitives.

## Source Basis

- [`app-tools/templates/default-starter/src/main.ts`](https://github.com/nimiplatform/nimi/blob/main/app-tools/templates/default-starter/src/main.ts)
- [`examples/sdk/01-first-call.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/01-first-call.ts)
- [`examples/sdk/02-streaming.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/02-streaming.ts)
- [`examples/sdk/advanced/raw-stream-turn.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/advanced/raw-stream-turn.ts)
- [`sdks/typescript/core/ai/local-app-model.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/local-app-model.ts)
- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)

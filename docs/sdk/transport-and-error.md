<!-- nimi-docs: {"authority":["rule.nimi.runtime.remote-access.direct-transport","rule.nimi.runtime.remote-access.asset-write-stream","rule.nimi.runtime.remote-access.connection-lifetime"],"sources":["sdks/typescript/types/index.ts","sdks/typescript/types/errors.ts","sdks/typescript/core-client/index.ts","sdks/typescript/runtime/remote.ts","sdks/typescript/runtime/remote-data-channel.ts","sdks/typescript/core/testing/index.ts","examples/sdk/06-errors.ts","examples/sdk/13-testing-with-sdk.ts"]} -->

# Handle interruptions and test recovery

If a connection drops after the user submits an image job, the job may still be running. Look up the saved `clientSubmissionId` before offering to start another job. For a text stream, keep the draft and check the interruption details before offering to retry.

Use `@nimiplatform/sdk/types` to inspect errors and `@nimiplatform/sdk/testing` to simulate failures. Test the actual connection and model separately on each supported platform.

## Shared types and utilities (`@nimiplatform/sdk/types`)

| Export | Purpose |
| --- | --- |
| `JsonPrimitive`, `JsonValue`, `JsonObject`, `isJsonObject`, `asJsonObject` | Strict JSON value types and runtime narrowers. |
| `NimiError`, `NimiErrorSource`, `NimiExecutionDiagnostic`, `NimiExecutionInterruption`, `NimiRejectionLayer` | Normalized error shape (`'realm' \| 'runtime' \| 'sdk'`) carrying `reasonCode`, `actionHint`, `traceId`, `retryable`, `interruption`, and structured `diagnostic` metadata. |
| `isNimiError`, `asNimiError`, `createNimiError`, `extractNimiErrorFields` | Type guards and extractors for safely narrowing unknown thrown values (including wrapped or `AggregateError`-merged errors). |
| `ReasonCode`, `ReasonCodeValue`, `isRetryableReasonCode` | Canonical platform reason code constants and retry classification. |
| `classifyOfflineError`, `classifyOfflineReasonCode`, `isRuntimeOfflineReasonCode`, `isRealmOfflineReasonCode`, `OfflineReasonCodeOwner` | Distinguishes `RUNTIME_UNAVAILABLE` / `RUNTIME_BRIDGE_DAEMON_UNAVAILABLE` (`'runtime'`) and `REALM_UNAVAILABLE` (`'realm'`) outages from application/input errors (returns `null` for `SDK_RUNTIME_REMOTE_UNAVAILABLE`). |
| `CoreMetadata`, `CoreUnaryRequest`, `CoreStreamRequest`, `CoreClientStreamRequest` | Low-level transport request descriptors. |
| `requestWithRetry`, `getRetryDelayMs`, `RetryOptions`, `RetryEvent`, `RetryReasonKind` | Configurable backoff and retry observers. |
| `createNimiClientId`, `createNimiUlid` | Client-side ID generators (for example, `clientSubmissionId` for durable Scenario Jobs). |

### Keep identifiers scoped to their owner

Many SDK identifiers are strings at runtime, but they are **not interchangeable**:

- A Realm Character ID is not a LocalAgent `agentHandle`. Always pass the session-scoped `agentHandle` returned by `client.agents.listReferences()`; never cast raw local agent IDs into handles.
- An `artifactId` from `client.ai.artifacts.uploadStream` or a completed Scenario Job does not grant ambient access across Apps or sessions. Persist long-term files in App storage via `client.storage.assets.adoptArtifact`.

## Typed error inspection and recovery branching

Never parse raw error messages to drive UI or retry logic. Narrow errors with `isNimiError` and `extractNimiErrorFields`:

<<< ../../examples/sdk/06-errors.ts#inspect

Branch recovery behavior in priority order:

1. **`interruption.resubmitDisposition === 'outcome-uncertain'`**: Never auto-resubmit. The request may have completed or billed upstream before the connection dropped. Inspect the durable Job (`lookupSubmission` / `get`) or authoritative state first.
2. **`interruption.resubmitDisposition === 'caller-may-resubmit'`**: Safe to retry (for example, Runtime restarted before committing work).
3. **Offline & remote disconnect detection**: `classifyOfflineError(error)` returns `'runtime'` for `RUNTIME_UNAVAILABLE` (and `RUNTIME_BRIDGE_DAEMON_UNAVAILABLE`) and `'realm'` for `REALM_UNAVAILABLE`, **but returns `null` for `SDK_RUNTIME_REMOTE_UNAVAILABLE`** (`sdks/typescript/runtime/remote-data-channel.ts`). Handle remote WebRTC disconnects reliably by checking **`shell.snapshot.runtime.status`** (`'disconnected'`, `'recovering'`, `'unavailable'`) **and** the exact **`reasonCode`** (`SDK_RUNTIME_REMOTE_UNAVAILABLE` / `RUNTIME_UNAVAILABLE`).
4. **`ReasonCode` categories**: Map access/session errors (`LOCAL_APP_OPERATION_UNAVAILABLE` for an uncovered `app_access` domain, `LOCAL_APP_SESSION_REVOKED`, `LOCAL_APP_ACCESS_DENIED`, `INTEGRATION_PERMISSION_REQUIRED`, `AUTH_CONTEXT_MISSING`), model readiness (`AI_CONFIG_NOT_FOUND`, `AI_LOADOUT_NOT_CONFIGURED`, `AI_MODEL_NOT_READY`, `AI_CONNECTOR_CREDENTIAL_MISSING`), transient provider issues (`AI_PROVIDER_RATE_LIMITED`, `AI_PROVIDER_TIMEOUT`, `AI_PROVIDER_UNAVAILABLE`), and input rejections (`AI_INPUT_INVALID`, `AI_CONTENT_FILTER_BLOCKED`).

`error.diagnostic?.layer` further pinpoints where rejection occurred: `'config_or_routing'`, `'custody_or_input'`, `'dialect_surface'`, `'upstream_or_engine'`, `'wire_decode'`, or `'transport'`.

<<< ../../examples/sdk/06-errors.ts#classify

## Transport semantics and durable recovery

Native Desktop Apps communicate over the Host's protected carrier; remote Web and Android Apps communicate over a direct **Pion WebRTC v4 data channel** to the user's primary Desktop Runtime.

### Connection lifetime and direct networking

Remote WebRTC connections use STUN-only ICE discovery (no TURN relay) and hold a 15-second grace window (`disconnectGraceMs` in `connectRemoteRuntime`) across transient `'disconnected'` drops, while immediately closing on `'failed'`/`'closed'`, DataChannel closure, source revocation, binding loss, or account switch. On resume, `@nimiplatform/app-shell` opens a fresh technical connection without continuing ended streams or replaying dropped uploads; see [Account & Session Auth](/runtime/account-and-session) for the full connection lifecycle.

### Media uploads and bounded credits

- **Media input references**: Pass inline bytes or App-authorized artifact/asset references. The PC Runtime never fetches client-supplied URLs for Local or External routes; `httpsUrl` pass-through is accepted only on supported pure Cloud dialects (see [Multimodal Media](/runtime/multimodal)).
- **Bounded-credit writes**: Asset writes (`client.storage.assets.write` and `client.ai.artifacts.uploadStream`) stream chunks under Runtime-issued flow-control credits. A disconnect, cancellation, or source loss terminates the write as an error without committing a partial file or resuming automatically; restart the upload after reconnecting.

### Recovering uncertain durable Jobs (`clientSubmissionId`)

Save `clientSubmissionId` (generated with `createNimiClientId('job')`) before calling `client.ai.scenarioJobs.submit(...)`, reconcile uncertain outcomes with `lookupSubmission(clientSubmissionId)` and `get(jobId)`, and wire user stop actions to `cancel(jobId, reason)` — see [Streaming & Async Jobs](/runtime/streaming) for the full durable recovery protocol, [`examples/sdk/05-scenario-job.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/05-scenario-job.ts), and [Troubleshooting](/start/troubleshooting).

## Deterministic unit testing (`@nimiplatform/sdk/testing`)

Test streaming parsers, tool loops, structured output handling, and failure recovery without starting a live Runtime daemon using `@nimiplatform/sdk/testing`.

### Fast mock models (`createNimiMockModel`)

Use `createNimiMockModel`, `collectMockModelStream`, `createNimiToolCall`, `assertNimiEventOrder`, `assertNimiOutputSchema`, and `userTextMessage` to assert exact event ordering and tool-call round trips:

<<< ../../examples/sdk/13-testing-with-sdk.ts#mock-model

### Host failure and abort testing (`createNimiTestingHarness`)

When testing host-unavailable dispositions, unsupported methods, or deterministic trace seeds, pair `createNimiTestingHarness` with `createNimiTestingAiModel`:

<<< ../../examples/sdk/13-testing-with-sdk.ts#testing-harness

## Source Basis

- [`.nimi/spec/sdks/client-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/client-core.authority.yaml)
- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`sdks/typescript/types/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/types/index.ts)
- [`sdks/typescript/types/errors.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/types/errors.ts)
- [`sdks/typescript/core-client/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core-client/index.ts)
- [`sdks/typescript/runtime/remote.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote.ts)
- [`sdks/typescript/runtime/remote-data-channel.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote-data-channel.ts)
- [`sdks/typescript/core/testing/index.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/testing/index.ts)
- [`packages/app-shell/src/core/app-session.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/app-session.ts)
- [`examples/sdk/06-errors.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/06-errors.ts)
- [`examples/sdk/13-testing-with-sdk.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/13-testing-with-sdk.ts)

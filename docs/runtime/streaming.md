# Streaming, Scenario Jobs & Live Sessions

For a chat reply, stream text as it arrives. For an image the user expects to find after reopening the App, submit a durable Scenario Job and save its identifiers. For a live voice conversation, open a bidirectional session and close it when the user leaves.

Decide what should happen if the user disconnects. That choice determines which API to use and what your App must keep.

## Execution patterns and wire mapping

Protected Apps invoke `LocalApp`-scoped RPCs through `@nimiplatform/sdk`; direct host/internal callers use the corresponding direct RPCs on `RuntimeAiService`, `RuntimeAiRealtimeService`, `RuntimeAiVisualSessionService`, and `RuntimeAiVideoSessionService`.

| Workload Pattern | Protected App RPC / Service | SDK Surface | Recovery & Completion Model |
| --- | --- | --- | --- |
| **Interactive Text Stream** | `RuntimeAiService.StreamLocalAppTextTurn` | `client.ai.text.streamTurn` | Ordered text/reasoning/tool-call deltas ending in an explicit terminal event (`completed` or `failed`). Socket drops do not fabricate completion. |
| **Synchronous Scenario** | `RuntimeAiService.ExecuteLocalAppScenario` | `client.ai.scenario.execute` | Single request/response across the 4 synchronous scenario types: `text-generate`, `text-embed` (returns opaque `spaceId`), `text-rerank`, and `text-decide`. |
| **Durable Scenario Job** | `SubmitLocalAppScenarioJob`, `GetLocalAppScenarioJob`, `SubscribeLocalAppScenarioJobEvents`, `CancelLocalAppScenarioJob` | `client.ai.scenarioJobs.{submit,get,lookupSubmission,subscribe,cancel}` | Persisted Job survives App close or disconnect. Recover uncertain submissions with `clientSubmissionId` + `lookupSubmission`; confirm final state with authoritative `get(jobId)`. |
| **Bidirectional Realtime** | `RuntimeAiRealtimeService` (`OpenRealtimeSession`, `AppendRealtimeInput`, `SubmitRealtimeOwnerControl`, `ReadRealtimeEvents`, `InterruptRealtimeOutput`, `CloseRealtimeSession`) | `client.ai.realtime.*` | Low-latency stateful audio/text session scoped to `(realtimeSessionId, generation)` and bound to the live peer session. |
| **Continuous Visual Session** | `RuntimeAiVisualSessionService` (`OpenVisualSession`, `AppendVisualSessionInput`, `InterruptVisualSession`, `CloseVisualSession`, `ReadVisualSessionEvents`) | `client.ai.visualSessions.{open,append,interrupt,waitForEnd,close}` | Stateful multi-frame visual session with explicit interrupt and end synchronization. |
| **Live Video Frame Session** | `RuntimeAiVideoSessionService` (`OpenVideoSession`, `SubmitVideoSessionFrame`, `ReadVideoSessionResult`, `CloseVideoSession`) | `client.ai.videoSessions.{open,submitFrame,read,close}` | Local-carrier frame-submission pipeline (not exposed on the portable remote Web/Android client). |

## Durable Scenario Jobs lifecycle

Heavy or long-running tasks—image/video generation, upscaling, speech synthesis/transcription, voice creation, music generation, and `text-annotate`—run as durable Scenario Jobs.

```text
  App persists clientSubmissionId
        |
        v
  scenarioJobs.submit(spec, { clientSubmissionId })
        |
        +--> [response lost?] ---> scenarioJobs.lookupSubmission(clientSubmissionId)
        |
        v
  jobId returned (queued / running)
        |
        +--> optional: scenarioJobs.subscribe(jobId)  (live UI hints only)
        +--> authoritative: scenarioJobs.get(jobId)   (confirm terminal state)
        |
        +--> explicit user cancel: scenarioJobs.cancel(jobId, reason)
        |
        v
  Terminal: completed | failed | canceled | timeout
```

### 1. Persist `clientSubmissionId` before submitting

Save a unique `clientSubmissionId` in App storage before calling `submit`. If the App crashes or the transport drops before the response arrives, look up the original submission instead of submitting a duplicate Job.

<<< ../../examples/sdk/05-scenario-job.ts#submit

### 2. Recover an uncertain submission

<<< ../../examples/sdk/05-scenario-job.ts#recover

### 3. Observe progress and confirm authoritative completion

Subscription events (`subscribe`) are live progress hints for UI rendering—never treat a closed stream as proof of success or failure. Always confirm terminal status via `client.ai.scenarioJobs.get(jobId)`. Distinguishing `response.observationIssue` from a terminal `job.status === 'failed'` prevents transient transport glitches from looking like failed inference.

<<< ../../examples/sdk/05-scenario-job.ts#observe

### 4. Explicit cancellation vs. stopping observation

Aborting an `AbortSignal` or canceling a subscription stops **observation** only—the background Job keeps running in Runtime. To request stopping execution itself, call `cancel` explicitly and inspect the returned Job status (and `stopOutcome` when present) to see whether stoppage was confirmed.

<<< ../../examples/sdk/05-scenario-job.ts#cancel

## Bidirectional realtime sessions (`RuntimeAiRealtimeService`)

`RuntimeAiRealtimeService` provides stateful, generation-scoped text and PCM audio interaction (`realtime.interact`) on both local and admitted remote Web/Android peers.

- **Ownership & Fencing:** Runtime binds each session to the initiating Account, App, and live peer session (`realtimeSessionId` + `generation`). If the peer disconnects or is revoked, Runtime releases the upstream provider immediately; a replacement connection must open a fresh session.
- **Explicit Turn Control:** Callers choose `owner-controlled` + `manual` turn detection (shown below) or provider-assisted modes where supported, append text or PCM audio frames, issue `start-response` / `interrupt`, and close the session in a `finally` block.

<<< ../../examples/sdk/12-storage-and-agents.ts#ai-realtime

## Visual and video sessions

- **`RuntimeAiVisualSessionService` (`client.ai.visualSessions`):** Manages stateful visual sessions via `open`, `append`, `interrupt`, `waitForEnd`, and `close`, streaming structured visual events back to the App.
- **`RuntimeAiVideoSessionService` (`client.ai.videoSessions`):** Provides `OpenVideoSession`, `SubmitVideoSessionFrame`, `ReadVideoSessionResult`, and `CloseVideoSession` for frame-by-frame local video processing on native Desktop carriers.

## Backpressure, ordering, and transport rules

- **Strict Ordering & Separation of Envelopes:** Text streams preserve exact delta sequence order and separate content chunks, reasoning summaries, tool calls, usage stats, and terminal lifecycle frames.
- **Bounded Buffers & Concurrency Limits:** Runtime enforces `globalConcurrencyLimit` (default `8`), `perAppConcurrencyLimit` (default `2`), bounded stream buffers, and subscription timeouts so slow consumers cannot exhaust daemon memory.
- **Remote WebRTC Carrier Bounds (`nimi-runtime-v1`):** Each direct WebRTC peer allows at most 16 concurrent active calls, fragments payloads into 16 KiB frames (up to 32 MiB assembled content + 1 MiB envelope), and uses strictly increasing nonzero `uint32` request IDs so disconnected frames can never replay.

## Related documentation

- [Multimodal Capabilities & Media Custody](/runtime/multimodal)
- [Voice Asset Lifecycle](/runtime/voice-asset-lifecycle)
- [Transport, Retries & Error Handling](/sdk/transport-and-error)

## Source Basis

- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`proto/runtime/v1/ai.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/ai.proto)
- [`proto/runtime/v1/ai_realtime.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/ai_realtime.proto)
- [`examples/sdk/05-scenario-job.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/05-scenario-job.ts)
- [`examples/sdk/12-storage-and-agents.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/12-storage-and-agents.ts)

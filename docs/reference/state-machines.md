<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a"],"sources":["proto/runtime/v1/common.proto","proto/runtime/v1/audit.proto","proto/runtime/v1/ai.proto"]} -->

# Check Runtime health and job status

A `READY` Runtime can accept requests while an individual model still needs preparation. A submitted job has its own state. If the user clicked Stop, inspect the job’s terminal state and `stopOutcome` before reporting the outcome.

## 1. Runtime Daemon Health Lifecycle

Defined by `RuntimeHealthStatus` in `proto/runtime/v1/audit.proto`:

```text
STARTING ──> READY <──> DEGRADED
   │           │           │
   └───────────┴───────────┴──> STOPPING ──> STOPPED
```

| State | Meaning | Permitted Operations |
| --- | --- | --- |
| `STARTING` | Daemon booting, loading config, initializing stores and local catalogs | Internal initialization only; RPC callers wait for readiness |
| `READY` | Core daemon operational and serving protected RPCs | Full RPC traffic; individual AI slots still depend on prepared local models or active Connectors |
| `DEGRADED` | Core daemon alive, but one or more subsystems or diagnostics report degraded health | Diagnostics and unaffected subsystem operations remain available |
| `STOPPING` | Graceful shutdown in progress, draining active streams and flushing buffers | Rejects new submissions; drains existing work within shutdown timeout |
| `STOPPED` | Daemon has finished shutting down or is not running | No RPC traffic served; start Runtime before dispatching requests |

## 2. Asynchronous `ScenarioJob` State Machine

Long-running AI operations (image/video/music generation, voice creation, speech synthesis/transcription, upscaling, OCR, and structured batch jobs) execute as durable `ScenarioJob` records via `client.ai.scenarioJobs`:

```text
SUBMITTED ──> QUEUED ──> RUNNING ──> COMPLETED (terminal)
    │            │          │
    │            │          ├──> FAILED   (terminal)
    │            │          ├──> TIMEOUT  (terminal)
    └────────────┴──────────┴──> CANCELED (terminal; inspect stopOutcome)
```

| State | Terminal? | Meaning |
| --- | :---: | --- |
| `SUBMITTED` | No | Request validated and persisted with its `clientSubmissionId`, awaiting scheduler placement |
| `QUEUED` | No | Enqueued in Runtime's worker pool, waiting for local GPU/CPU or cloud concurrency capacity |
| `RUNNING` | No | Active inference or provider polling in progress |
| `COMPLETED` | **Yes** | Execution succeeded; output artifacts are finalized and readable via `client.ai.artifacts.read` or persisted into App storage with `client.storage.assets.adoptArtifact` |
| `FAILED` | **Yes** | Execution failed with a structured `reasonCode` and diagnostic details |
| `TIMEOUT` | **Yes** | Job exceeded its provider or Runtime maximum execution window |
| `CANCELED` | **Yes** | Stoppage was requested via `client.ai.scenarioJobs.cancel`; inspect `stopOutcome` |

### `submissionOutcome` and `stopOutcome`

- **`submissionOutcome`** (`'not-dispatched' | 'unknown' | 'accepted' | 'rejected'`): Reports whether a job dispatch never left the client (`not-dispatched`), reached an ambiguous handoff (`unknown`), was persisted (`accepted`), or was cleanly rejected (`rejected`). When a client disconnects mid-submit or observes `unknown`, look up the original `clientSubmissionId` with `client.ai.scenarioJobs.lookupSubmission` rather than blindly submitting a duplicate job.
- **`stopOutcome`** (`'not-dispatched' | 'confirmed' | 'unconfirmed'`, relevant on `CANCELED` / stop attempts): Distinguishes whether cancellation never dispatched (`not-dispatched`), underlying engine/provider execution was verified stopped (`confirmed`), or stoppage could not be confirmed upstream (`unconfirmed`). Other terminal states (`COMPLETED`, `FAILED`, `TIMEOUT`) do not populate `stopOutcome`.

## Related Lifecycles

- **Avatar Readiness (`CompositionState`)**: See [Nimi Avatar Overview](/avatar/#instance-launch-and-compositionstate-lifecycle).
- **Realm World Authoring (`WorldCore` + `baseContentHash`)**: See [Realm & Worlds](/platform/worlds-and-realm#world-and-character-authoring-lifecycle).

## Source Basis

- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`proto/runtime/v1/common.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/common.proto)
- [`proto/runtime/v1/audit.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/audit.proto)
- [`proto/runtime/v1/ai.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/ai.proto)

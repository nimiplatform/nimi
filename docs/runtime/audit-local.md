# Inspect local health and AI activity

When a request appears stuck, check Runtime health and the active AI snapshot in Desktop Home. For an earlier request, compare the time of the call with recent usage and cloud history. A snapshot alone cannot tell you whether a completed job’s output was saved by the App.

`RuntimeAuditService` (`proto/runtime/v1/audit.proto`) supplies these read-only diagnostics. Desktop Home receives no prompt, output, endpoint or credential in the diagnostic views.

## Investigate a Failed Request

Follow this four-step triage sequence when an App call fails unexpectedly:

1. **Capture the SDK Error Fields:** Extract `reasonCode`, `actionHint`, `traceId`, and `retryable` from the thrown `NimiError` (or terminal stream `failed` event):

```ts
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';

export async function traceOperation<T>(runAppOperation: () => Promise<T>): Promise<T> {
  try {
    return await runAppOperation();
  } catch (error) {
    const { reasonCode, actionHint, traceId, retryable } = extractNimiErrorFields(error);
    console.error({ reasonCode, actionHint, traceId, retryable });
    throw error;
  }
}
```

2. **Check Service & Environment Health:**
   - **Installed Nimi Home (all platforms):** Check Runtime status, active AI tasks, and diagnostics inside Desktop Home. On **Windows installed service** builds, you can also run `nimi status` or `nimi doctor` in a terminal (macOS supervises Runtime directly inside Desktop Home).
   - **Monorepo contributors (`nimi` workspace):** Run `pnpm runtime:cmd -- doctor` and `pnpm runtime:health`, or inspect the live terminal running `pnpm dev:runtime` (`nimi logs` intentionally does not expose protected service logs).
3. **Query Bounded Audit & Cloud History by `traceId` / Time Window:**
   - In Desktop Home diagnostics (or via privileged host calls), filter `ListDesktopAuditEvents` by `trace_id` (or `request_id`) and a bounded UTC window (at most 7 days) to confirm which domain (`ai`, `auth`, `integration`, `app`, `remote_access`), operation, and `ReasonCode` rejected the call.
   - For cloud failures, inspect `ListDesktopAICloudHistory` over the same time window to verify whether the attempt reached the upstream provider (`outcome`, `reason_code`, `usage_measured`) or failed earlier at config/custody validation (`RejectionLayer`).
4. **Verify Live Load & Resource Pressure:** Check `GetRuntimeHealth` (`status`, `queue_depth`, `active_inference_jobs`, `memory_bytes`, `vram_bytes`) and `GetDesktopAIActivitySnapshot` to rule out concurrency saturation or scheduling threshold denials (`diskDenialThresholdBytes`, `preemptionOccupancyPercent`).

## Audit Storage & Completeness Honesty

- **Storage Separation:** Durable Runtime audit rows live in Runtime's state store under `<dataRoot>/core` (or `<dataRoot>/dev/<realm>` in source development), while the OS-protected security ledger remains in the service-owned protected state root (such as `%ProgramData%\Nimi\Runtime\Protected` on Windows). `<dataRoot>/audit` holds local audit data outputs rather than the security ledger.
- **No Fabricated Totals or Billing Claims:** `DesktopAICostEstimate` values are local estimates (`estimated_amount`, `pricing_basis`) and never actual provider invoices. When a provider omits usage or an in-flight call has not finished reporting, Runtime reports `usage_measured: false`, `pending_usage_count`, and explicit `partial_reasons` instead of inventing zeroes.
- **External Executor Telemetry Boundary:** Desktop AI activity snapshots and cloud history cover Runtime-managed `LOCAL` Loadouts and `CLOUD` Connectors; third-party External Executors (such as user-run Ollama or ComfyUI servers) keep their own execution logs and metrics outside Runtime's cloud history.
- **Correlation Keys:** Every request carries a canonical `trace_id` (aligned with `request_id` on `AuditEventRecord` and `DesktopAuditEventProjection`).

## Host & Contributor Reference: `RuntimeAuditService` (9 RPCs)

| RPC | Stream? | Audience / Carrier | What It Returns |
| --- | :---: | --- | --- |
| `GetRuntimeHealth` | Unary | Operations / Home | `RuntimeHealthStatus` (`STOPPED`, `STARTING`, `READY`, `DEGRADED`, `STOPPING`), `queue_depth`, `active_inference_jobs`, CPU/RAM/VRAM samples, and `sampled_at`. |
| `SubscribeRuntimeHealthEvents` | Server stream | Operations / Home | Sequenced `RuntimeHealthEvent` updates as daemon health or load changes. |
| `GetDesktopAIActivitySnapshot` | Unary | Protected Desktop Home | Current in-flight `DesktopAIExecution` attempts (`route`: `LOCAL` / `CLOUD`, `state`: `RUNNING` / `OBSERVATION_UNKNOWN`, capability, models, source), plus completeness flags (`records_complete`, `partial_reasons`). |
| `SubscribeDesktopAIActivity` | Server stream | Protected Desktop Home | Live `DesktopAIActivitySnapshot` revisions as executions start or finish. |
| `GetDesktopAIUsageSummary` | Unary | Protected Desktop Home | Half-open UTC window (at most **7 days**, optional `connector_ref` filter) returning `DesktopAIUsageTotals` (`attempt_count`, `measured_attempt_count`, `pending_usage_count`, `input_tokens`, `output_tokens`, `cached_input_tokens`, `reasoning_output_tokens`, `compute_ms`, `unpriced_attempt_count`), grouped breakdowns, cost estimates, and explicit completeness flags (`source_complete`, `time_complete`, `quantity_complete`, `attribution_complete`). |
| `ListDesktopAICloudHistory` | Unary | Protected Desktop Home | Paginated `DesktopAICloudAttempt` records filtered by `connector_ref` and time range, with `outcome` (`RUNNING`, `SUCCEEDED`, `FAILED`, `CANCELLED`, `UNKNOWN`), `reason_code`, `usage_measured`, and per-model `UsageStats`. Carries zero prompts, outputs, endpoints, or secrets. |
| `ListDesktopAuditEvents` | Unary | Protected Desktop Home | Wire-whitelisted `DesktopAuditEventProjection` (`audit_id`, `request_id`, `app_id`, `domain`, `operation`, `reason_code`, `trace_id`, `timestamp`, `caller_kind`) over a required time window of at most **7 days**. Sensitive `payload`, `subject_user_id`, `token_id`, and `principal_id` fields do not exist on this wire message. |
| `ListAuditEvents` | Unary | Privileged / Internal | Full `AuditEventRecord` query by `app_id`, `subject_user_id`, `domain`, `reason_code`, `caller_kind`, and time window. |
| `ExportAuditEvents` | Server stream | Privileged / Internal | Streams `AuditExportChunk` batches (`export_id`, `sequence`, `chunk`, `eof`, `mime_type`, optional compression) over a time window. Interrupted exports yield partial bytes; request a new export over the target window. |

On protected Desktop RPCs (`GetDesktopAIActivitySnapshot`, `GetDesktopAIUsageSummary`, `ListDesktopAICloudHistory`, `ListDesktopAuditEvents`), Runtime derives the authenticated account from the native carrier—requests deliberately accept no caller-supplied account selector.

## Related Documentation

- [CLI, Startup & Configuration](/runtime/cli-and-config)
- [Transport, Retries & Error Handling](/sdk/transport-and-error)
- [Error Ownership Reference](/reference/error-ownership)
- [Troubleshooting](/start/troubleshooting)

## Source Basis

- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`proto/runtime/v1/audit.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/audit.proto)
- [`runtime/internal/config/types.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/types.go)
- [`runtime/internal/config/data_plane.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/data_plane.go)

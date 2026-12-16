<!-- nimi-docs: {"authority":["definition.nimi.runtime.rpc-foundations.error-plane","definition.nimi.sdks.client-core.error-projection-plane","rule.nimi.sdks.client-core.r021"],"sources":["sdks/typescript/types/errors.ts","proto/runtime/v1/common.proto","config/sdks-error-codes.yaml"]} -->

# Diagnose an SDK error

Start with `NimiError.reasonCode` and `actionHint`. A missing slot can send the user to Nimi Center. A lost reply to a job submission calls for a lookup using the original `clientSubmissionId`. Keep the `traceId` for diagnostics and preserve the user’s draft while you recover.

For [transport failures and recovery tests](/sdk/transport-and-error), inspect the interruption details before deciding whether to submit again.

## `NimiError` Shape

| Field | Type | Meaning |
| --- | --- | --- |
| `reasonCode` | `string` | Primary machine-readable error code (e.g. `AI_MODEL_NOT_READY`, `LOCAL_APP_SESSION_REVOKED`, `AI_PROVIDER_RATE_LIMITED`). |
| `code` | `string` | Error code aligned with `reasonCode` or wire error token. |
| `source` | `'realm' \| 'runtime' \| 'sdk'` | Which layer originated the failure. |
| `actionHint` | `string` | Suggested recovery token (e.g. `check_runtime_logs`, `retry_or_check_runtime_status`). |
| `traceId` | `string` | Correlation ID linking client errors to Runtime audit logs (synthetic `offline_*` prefix when generated offline). |
| `retryable` | `boolean` | Whether safe retry is permitted. Always forced `false` when `interruption.resubmitDisposition === 'outcome-uncertain'`. |
| `interruption` | `{ cause, resubmitDisposition }` | Present when execution was interrupted (e.g. `cause: 'runtime-restart'`, with `caller-may-resubmit` vs. `outcome-uncertain`). |
| `diagnostic` | `NimiExecutionDiagnostic` | Optional 7-field execution breakdown: `layer`, `dialect`, `field`, `upstreamStatus?`, `upstreamCode`, `upstreamMessage`, `retryable`. |

`diagnostic.layer` pinpoints where an AI execution failed across six closed layers: `config_or_routing`, `custody_or_input`, `dialect_surface`, `upstream_or_engine`, `wire_decode`, and `transport`.

## Practical `reasonCode` Families

### Runtime Reason Codes (`proto/runtime/v1/common.proto`)

| Family / Prefix | Representative Codes | Typical Cause & Remediation |
| --- | --- | --- |
| **Local App Session & Access (`LOCAL_APP_*`)** | `LOCAL_APP_SESSION_REVOKED`, `LOCAL_APP_ACCESS_DENIED`, `LOCAL_APP_OPERATION_UNAVAILABLE`, `LOCAL_APP_OWNER_UNAVAILABLE` | Primary v2 App session and access family. Session expired/revoked, unconfirmed Tier-2 remote source, missing `app_access` domain in `nimi.app.yaml`, or ungranted Integration operation (surfaced as `LOCAL_APP_OPERATION_UNAVAILABLE` with `'INTEGRATION_PERMISSION_REQUIRED'` in `asNimiError(error).details?.reasonMetadata?.integration_reason` or `error.message`). Re-establish via `@nimiplatform/app-shell`, declare the domain, or direct the user to **Nimi Home → Integrations**. |
| **Session & Envelope** | `SESSION_EXPIRED`, `PRINCIPAL_UNAUTHORIZED`, `APP_NOT_REGISTERED`, `PROTOCOL_ENVELOPE_INVALID` | Protected App session expired, account switched, or invalid envelope. Re-acquire session via `@nimiplatform/app-shell` and refresh handles. |
| **Scoped App Authorization (`APP_*`)** | `APP_AUTHORIZATION_DENIED`, `APP_CONSENT_MISSING`, `APP_RESOURCE_OUT_OF_SCOPE`, `APP_TOKEN_REVOKED` | Legacy or specialized authorization gates (for example, spend-visibility authorization checks). Confirm the App's declared scope or prompt re-authorization in PC Home. |
| **Auth (`AUTH_*`)** | `AUTH_TOKEN_INVALID`, `AUTH_TOKEN_EXPIRED`, `AUTH_REVOCATION_UNAVAILABLE` | Realm JWT or revocation check failed. Prompt online re-authentication in Nimi Home. |
| **AI Config, Loadouts & Routing (`AI_CONFIG_*`, `AI_LOADOUT_*`, `AI_MODEL_*`, `AI_ROUTE_*`, `AI_CONNECTOR_*`, `EXTERNAL_EXECUTOR_*`)** | `AI_CONFIG_NOT_FOUND`, `AI_LOADOUT_NOT_CONFIGURED`, `AI_LOADOUT_DRIVER_UNAVAILABLE`, `AI_MODEL_NOT_FOUND`, `AI_MODEL_NOT_READY`, `AI_ROUTE_UNSUPPORTED`, `AI_ROUTE_FALLBACK_DENIED`, `AI_CONNECTOR_DISABLED`, `AI_CONNECTOR_CREDENTIAL_MISSING`, `EXTERNAL_EXECUTOR_NOT_FOUND`, `EXTERNAL_EXECUTOR_DISABLED`, `EXTERNAL_EXECUTOR_CREDENTIAL_MISSING` | Slot is unconfigured, local weights or Loadout driver are not prepared, route violates `local_only`, or cloud Connector / External Executor is disabled. Open Nimi Center (`shell.openCenter({ section: 'models', slotId })`). |
| **Local Models & Execution (`AI_LOCAL_*`, `AI_LOCAL_EXECUTION_*`)** | `AI_LOCAL_MODEL_UNAVAILABLE`, `AI_LOCAL_SERVICE_UNAVAILABLE`, `AI_LOCAL_DOWNLOAD_HASH_MISMATCH`, `AI_LOCAL_COMPONENT_INCOMPATIBLE`, `AI_LOCAL_EXECUTION_LOAD_FAILED`, `AI_LOCAL_EXECUTION_INFERENCE_FAILED`, `AI_LOCAL_EXECUTION_OUT_OF_MEMORY`, `AI_LOCAL_EXECUTION_PROCESS_CRASHED` | Local engine stopped, out of memory/VRAM, model load failed, missing companion asset slot, or integrity check failed. Direct user to Nimi Home -> **AI Capabilities** to repair or re-import. |
| **Provider & Execution (`AI_PROVIDER_*`, `AI_CONTENT_FILTER_BLOCKED`, `AI_EXECUTION_INTERRUPTED`)** | `AI_PROVIDER_UNAVAILABLE`, `AI_PROVIDER_AUTH_FAILED`, `AI_PROVIDER_RATE_LIMITED`, `AI_PROVIDER_TIMEOUT`, `AI_PROVIDER_INTERNAL`, `AI_CONTENT_FILTER_BLOCKED`, `AI_EXECUTION_INTERRUPTED`, `AI_INPUT_LIMIT_EXCEEDED` | Outbound DLP blocked secret material, upstream rate-limit/timeout, or Runtime restarted mid-turn. Check `retryable`, `diagnostic`, and `interruption.resubmitDisposition`. |
| **Media & Jobs (`AI_MEDIA_*`)** | `AI_MEDIA_SPEC_INVALID`, `AI_MEDIA_OPTION_UNSUPPORTED`, `AI_MEDIA_JOB_NOT_FOUND`, `AI_MEDIA_JOB_NOT_CANCELLABLE`, `AI_MEDIA_IDEMPOTENCY_CONFLICT` | Invalid media `inputs[]` or options, unknown job ID, or conflicting `clientSubmissionId`. Validate inputs and inspect job via `lookupSubmission`. |

### SDK Reason Codes (`config/sdks-error-codes.yaml`)

- **`SDK_CONFIG` / `SDK_CORE`** (`SDK_APP_ID_REQUIRED`, `SDK_TRANSPORT_INVALID`, `SDK_CORE_TRANSPORT_REQUIRED`): Client misconfiguration—fix caller setup; do not retry.
- **`SDK_HOST`** (`SDK_HOST_UNAVAILABLE`, `SDK_HOST_CAPABILITY_DENIED`, `SDK_INVALID_INPUT`): Host bridge unavailable or rejected input.
- **`SDK_RUNTIME` / `SDK_AI`** (`SDK_RUNTIME_REMOTE_UNAVAILABLE`, `SDK_RUNTIME_NODE_GRPC_STREAM_BACKPRESSURE`, `SDK_AI_CONFIG_INVALID`, `SDK_AI_RUNTIME_OUTPUT_INVALID`): Remote WebRTC channel disconnected (note that `classifyOfflineError` returns `null` for `SDK_RUNTIME_REMOTE_UNAVAILABLE`, so match the string explicitly alongside `shell.snapshot.runtime.status`), transport backpressure, invalid slot config, or malformed Runtime payload.

## Handling `NimiError` in an App

```ts
import type { NimiShellElement } from '@nimiplatform/app-shell';
import { asNimiError, isNimiError } from '@nimiplatform/sdk/types';

export async function runWithErrorHandling(
  shell: NimiShellElement,
  operation: () => Promise<void>,
): Promise<void> {
  try {
    // e.g. invoke client.ai.text.streamTurn(...) or client.ai.scenarioJobs.submit(...)
    await operation();
  } catch (cause) {
    const err = asNimiError(cause);
    if (err.reasonCode === 'AI_MODEL_NOT_READY' || err.reasonCode === 'AI_MODEL_NOT_FOUND') {
      shell.openCenter({ section: 'models', slotId: 'main' });
      return;
    }
    if (err.interruption?.resubmitDisposition === 'outcome-uncertain') {
      // Inspect existing job/submission rather than blindly resubmitting.
      console.warn('Check job status before retrying', err.traceId);
      return;
    }
    if (err.retryable) {
      // Safe to retry with backoff for idempotent operations.
    }
    if (isNimiError(err) && err.diagnostic) {
      console.error(err.diagnostic.layer, err.diagnostic.upstreamCode, err.traceId);
    }
  }
}
```

## Ownership and Retry Rules

| Layer | Owns | Retry Posture |
| --- | --- | --- |
| **Realm** | Account auth, social, world mutations (`baseContentHash` conflicts) | Re-read resource before retrying `replace`; never retry auth failures silently. |
| **Runtime** | Model execution, Connectors, Loadouts, jobs, DLP, session/access enforcement | Retry only when `retryable: true` and operation is idempotent; for `outcome-uncertain` or async jobs, query `lookupSubmission` / `get` first. |
| **SDK** | Argument validation, transport framing, `NimiError` normalization | Validation errors fail closed (`retryable: false`); offline errors are tagged with `offline_*` trace IDs. |
| **App / Home UI** | Contextual prompts, Nimi Center routing, preserving committed turns on interrupted streams | Clear incomplete streamed tokens on stop/disconnect while preserving committed history. |

## Source Basis

- [`.nimi/spec/runtime/rpc-foundations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/rpc-foundations.authority.yaml)
- [`.nimi/spec/sdks/client-core.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/client-core.authority.yaml)
- [`sdks/typescript/types/errors.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/types/errors.ts)
- [`proto/runtime/v1/common.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/common.proto)
- [`config/sdks-error-codes.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/sdks-error-codes.yaml)

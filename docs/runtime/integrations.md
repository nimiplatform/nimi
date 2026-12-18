<!-- nimi-docs: {"authority":["rule.nimi.runtime.integration.admission","rule.nimi.runtime.integration.app-provider-asset-transfer","rule.nimi.runtime.integration.provider-replacement","rule.nimi.runtime.integration.snapshot-observation","rule.nimi.sdks.feature-clients.integrations"],"sources":["sdks/typescript/core/app/local-app-runtime-platform-integration.ts","sdks/typescript/core/app/portable-client.ts","sdks/typescript/core/app/local-app-runtime-platform-activity.ts","runtime/internal/grpcserver/remote_transport.go","runtime/internal/services/integration/provider.go","runtime/internal/services/integration/service.go","runtime/internal/services/integration/store.go","apps/harness/src-electron/integration-tools.ts","apps/harness/src-electron/session-provider.ts"]} -->

# Connect Apps and services

A document editor can keep its own files and interface while offering a translation operation to another App. The user decides which App can call it. If the translated document needs review, publish a to-do that opens the original editor.

| Goal | API | Declare in `app_access` |
| --- | --- | --- |
| Find and call an operation on a connected service or another App | `client.integration.listCatalog` and `invoke` | `integration.consume` |
| Let other Apps request work from your App | `client.integration.registerProvider` on the local PC host | `integration.provide` |
| Show a notification or take the user back to a specific object | `client.activity.put` and `open` | `app.activity` |

An App can take either or both integration roles, with or without an Agent. Its own code controls its workflow, objects and results. To invite a user’s Agent to work with your App’s tools, see [Agent work](/runtime/agents-and-memory#agent-work).

## Call an operation {#consume}

1. Declare `integration.consume`. In **Nimi Home → Integrations**, the user connects a service or selects an App provider and grants specific operations to your App. Runtime keeps connection credentials.
2. Use `listCatalog()` to find targets. Match the intended provider and operation, check `available` and `permittedOperations`, then validate the input against the current schema. If several targets match, ask the user to choose.
3. Call `invoke` with the selected `targetRef`. Keep the `callId` so you can check the outcome without repeating the operation.

A grant applies to the selected App, target and operations. It can be reused and revoked separately for each consumer. Harness may still ask for confirmation before a particular write. If an operation lacks permission (or its grant is revoked mid-session), `invoke` fails closed with `reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE'` and surfaces `'INTEGRATION_PERMISSION_REQUIRED'` in `asNimiError(error).details?.reasonMetadata?.integration_reason` (desktop) or `error.message` (remote)—direct the user to **Nimi Home → Integrations** to grant it.

### Methods on `client.integration`

Desktop and authorized remote Web and Android Apps share six consumer methods. The last row is optional.

| SDK Method | Wire RPC | Availability & Purpose |
| --- | --- | --- |
| `listCatalog()` | `ListIntegrationCatalog` | Visible App providers and external connections, with `operations` and `permittedOperations`. |
| `listConnections()` | `ListIntegrationConnections` | Configured external connections only. |
| `invoke({ targetRef, operation, inputJson, files? })` | `InvokeIntegrationCall` | Standard (local & remote). Starts a typed integration call (`inputJson` up to 256 KiB, with optional file inputs and a result destination). |
| `getCall({ callId })` | `GetIntegrationCall` | Standard (local & remote). Polls status (`accepted`, `completed`, `failed`, `canceled`, `unconfirmed`) and `resultJson`. |
| `listCalls({ limit })` | `ListIntegrationCalls` | Standard (local & remote). Reads recent call history (`limit` up to `100`). |
| `cancelCall({ callId })` | `CancelIntegrationCall` | Request cancellation in the current scope. A delivered write may already have taken effect. |
| `subscribeSnapshots?(query, { signal })` | `SubscribeIntegrationSnapshots` | Remote consumers can observe `{ cursor, resultJson }` updates from an online App provider. |

Check that `subscribeSnapshots` exists. This optional method requires permission for a read operation marked `snapshotRead: true`. Such operations require a subscription and reject `invoke`. The local `NimiLocalAppIntegrationClient` does not expose subscriptions.

### Read the receipt

The following TypeScript example assumes a single eligible provider for the operation and performs one status check. It can still return `accepted`.

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { asNimiError, isJsonObject } from '@nimiplatform/sdk/types';

function isIntegrationPermissionRequired(error: unknown): boolean {
  const err = asNimiError(error);
  if (err.reasonCode !== 'LOCAL_APP_OPERATION_UNAVAILABLE') {
    return false;
  }
  const metadata = err.details?.reasonMetadata;
  if (isJsonObject(metadata) && typeof metadata.integration_reason === 'string'
      && metadata.integration_reason.trim()) {
    return metadata.integration_reason.trim() === 'INTEGRATION_PERMISSION_REQUIRED';
  }
  return err.message === 'INTEGRATION_PERMISSION_REQUIRED';
}

export async function runPermittedIntegration(
  client: NimiAppRuntimeClient,
  operationName: string,
  payload: Record<string, unknown>,
) {
  const targets = await client.integration.listCatalog();
  const target = targets.find(
    (item) => item.available && item.permittedOperations.includes(operationName),
  );
  if (!target) {
    const knownTarget = targets.find((item) =>
      item.operations.some((op) => op.name === operationName),
    );
    if (knownTarget && !knownTarget.available) {
      throw new Error(`Provider "${knownTarget.displayName}" is offline; open it on PC first.`);
    }
    throw new Error(
      `Ask the user to grant "${operationName}" in Nimi Home -> Integrations.`,
    );
  }

  try {
    const call = await client.integration.invoke({
      targetRef: target.targetRef,
      operation: operationName,
      inputJson: JSON.stringify(payload),
    });

    if (call.status === 'accepted') {
      return client.integration.getCall({ callId: call.callId });
    }
    return call;
  } catch (error) {
    if (isIntegrationPermissionRequired(error)) {
      throw new Error('Ask the user to grant this operation in Nimi Home -> Integrations.');
    }
    throw error;
  }
}
```

| Status | What to do |
| --- | --- |
| `accepted` | Keep the receipt. Query the same call with `getCall` and let the user continue working. |
| `completed` | Read the provider’s result and check its business meaning. A new task ID may mean the task has only just started. If the result has expired, the receipt may remain available with `INTEGRATION_RESULT_EXPIRED`. |
| `failed` or `canceled` | Show the outcome and preserve the draft for the user to inspect. |
| `unconfirmed` | A write may have reached the destination. Check the destination before offering another attempt. |

## Offer your own operations {#provide}

A local App can serve operations through `RuntimeIntegrationService` while its protected PC host session and handler remain active. The portable `NimiAppRuntimeClient` exposes the consumer API. Use the local `NimiLocalAppIntegrationClient` for provider methods. Remote Web and Android clients can consume operations. Only Nimi Home manages connections and permissions.

1. Declare `integration.provide`. Pass your current client to `getLocalIntegrationProvider` from `@nimiplatform/sdk/app`. When supported, use `registerProvider({ integrationId, displayName, operations, skill })` with a name, purpose, input and output JSON Schemas, `effect`, `retryPolicy: 'none'` and `supportsCancel: false`. Register the complete set each time. Removing or changing an operation's scope invalidates its grants. Display copy alone does not.
2. Call `pollProvider({ waitMs })` with a wait of up to 25,000 ms. Process `calls`, respect `canceledCallIds` and check object ownership against the Runtime-issued `consumerRef`.
3. Report the result via `completeProvider({ callId, resultJson, errorCode, output? })`. Keep long-running business progress in your App. Declare `snapshotRead: true` for snapshot-only reads, which cannot transfer files.
4. Call `unregisterProvider({ targetRef })` (`UnregisterIntegrationProvider`) when the handler stops. A retained catalog entry can describe an offline provider (`available: false`), and calls to an offline or revoked provider fail closed without auto-launching the App.

### Receive files and return a result

This example requires coordinated SDK, host, Runtime and App upgrades. The published SDK 0.26.0 lacks these fields and `getLocalIntegrationProvider`. Omit `files` for JSON-only calls. Add this `files` declaration to a write operation that checks one or two ZIPs and returns one PNG.

```ts
const files = {
  minInputs: 1, maxInputs: 2,
  inputMediaType: 'application/zip', outputMediaType: 'image/png',
}
```

Invoke with `invoke({ targetRef, operation, inputJson, files: { inputs, outputPath } })`. Supply each ordered input as `{ relativePath, source: { sha256, mediaType, sizeBytes } }` using metadata from your managed asset write. Use a fresh relative destination in your own partition. Each file must be nonempty and at most 32 MiB. Send at most eight inputs totaling at most 64 MiB. For no input, use zero counts, an empty media type and an empty array. For no output, leave the output type and path empty. Use `*/*` to allow any managed media type.

After checking the metadata and object access, receive the inputs under the original call ID. Implement `inspectAndSave` to read your own copies in order and return the structured result and your saved output using the same source shape as a single input.

```ts
const destinations = call.inputAssets.map(() => `inbox/${crypto.randomUUID()}`)
const receipt = await provider.completeProvider({
  callId: call.callId, receiveInputs: { destinations }, errorCode: '', resultJson: '',
})
if (!receipt.accepted) return
const { result, output } = await inspectAndSave(destinations)
await provider.completeProvider({
  callId: call.callId, resultJson: JSON.stringify(result), errorCode: '', output,
})
```

Skip receipt for zero inputs. The copies may have arrived even if processing later fails. Report the failure and clean up temporary files. Use `getCall` on the original call. `receivedInputs` counts confirmed inputs in order. A missing count means unknown.

In Harness, a follow-up action can take a string identifier from a previous file delivery in the same session. For example, add `"x-receipt-from": "document.requestTranslation"` to the `requestId` property in the input schema for `document.translationStatus`. Harness limits the choice to that result field from the same provider and session. This optional hint never triggers an operation or grants access. Providers still check caller and object ownership.

For an implementation, compare how [Harness discovers granted operations](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/integration-tools.ts) and [provides its own session operations](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/session-provider.ts). For example, the provider separates submitting a task from checking the receipt and reading the answer.

## Connect an external service

Home supports `mcp`, `telegram`, `weixin`, `feishu`, `qq-official` and `onebot-v11`. An MCP connection imports tool descriptions and schemas into the same catalog. Apps use the same `client.integration` methods and grants as for App providers. Home handles setup (`putConnection`, `startConnectionSetup`), inspection (`getManagement`), removal (`removeConnection`) and permission changes (`setPermission`).

## Bring users back to the original App {#activity}

Use `RuntimeAppActivityService` (`proto/runtime/v1/app_activity.proto`) when a draft needs attention. Every App on the account with `app.activity` can read published fields including custom data. Keep private content in the editor. Opening the item grants no access to the file and marking it read does not complete the task.

- **Publish & Upsert:** `client.activity.put` publishes an `'activity'` or `'todo'` (`todoState: 'open' | 'completed' | 'cancelled'`, requiring `objectRef`) with optimistic `revision`, `attention` flag, versioned `type` (e.g. `my-app.review.v1`; prefix `nimi.runtime.` is reserved), and optional `data` JSON (up to 32 KiB).
- **List, Stream & Mark Read:** `client.activity.list` returns paginated records plus `baselineChangeSeq`; pass that cursor into `client.activity.subscribe({ afterChangeSeq })` for live `upsert` / `remove` changes, and call `client.activity.markRead({ activityId, displayedRevision })` when viewed.
- **Cross-App Open Handoff:** Source Apps register `client.activity.onOpenRequest(handler)` to verify that the current signed-in account can open `req.objectRef`, actually navigate to that object, and resolve `'opened'` **only** after navigation succeeds (otherwise resolve `'object-unavailable'`, never acknowledging `'opened'` from a bare ID check). Consumers call `client.activity.open({ activityId })`—Desktop Home can launch or focus the source App on PC, whereas remote clients deliver open requests only to an already-online handler without launching Desktop targets.

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function publishAndHandleActivity(
  client: NimiAppRuntimeClient,
  openLocalDraftForCurrentAccount: (
    objectRef: string,
  ) => Promise<'opened' | 'not-found' | 'unavailable'>,
) {
  // Publish a versioned to-do item pointing to an App-owned object
  await client.activity.put({
    key: 'draft-42',
    revision: 1,
    kind: 'todo',
    todoState: 'open',
    attention: true,
    title: 'Review generated summary',
    objectRef: 'draft-42',
    type: 'notes-app.summary-review.v1',
    occurredAt: new Date(),
  });

  // Handle cross-app open handoffs when the user clicks this item in Home or another App
  const registration = client.activity.onOpenRequest(async (req) => {
    const result = await openLocalDraftForCurrentAccount(req.objectRef);
    // Return 'opened' only after verifying the current signed-in account can open
    // the object and completing navigation; report 'object-unavailable' otherwise.
    return result === 'opened' ? 'opened' : 'object-unavailable';
  });

  return registration;
}
```

## Inter-App messaging (`RuntimeAppService`)

At the Runtime gRPC layer, `RuntimeAppService` (`proto/runtime/v1/app.proto`) also exposes `SendAppMessage` and `SubscribeAppMessages` for supervised app-to-app message delivery alongside App launch/bind and private JSON/asset storage. For durable cross-App state sharing or user-facing notifications, prefer `client.integration` (explicit user-permitted tool/operation contracts) and `client.activity` (structured feed items with open handoffs).

## Related documentation

- [Storage & App Access](/build/storage-and-access)
- [App Access Reference](/reference/app-access)
- [Account Sessions, JWT Validation & Remote Access](/runtime/account-and-session)

## Source Basis

- [`.nimi/spec/runtime/integration.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/integration.authority.yaml)
- [`.nimi/spec/runtime/delegation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/delegation.authority.yaml)
- [`.nimi/spec/runtime/app-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/app-surface.authority.yaml)
- [`proto/runtime/v1/integration.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/integration.proto)
- [`proto/runtime/v1/app_activity.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/app_activity.proto)
- [`proto/runtime/v1/app.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/app.proto)
- [`sdks/typescript/core/app/local-app-runtime-platform-integration.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-integration.ts)
- [`sdks/typescript/core/app/portable-client.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/portable-client.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-activity.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-activity.ts)
- [`runtime/internal/grpcserver/remote_transport.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/grpcserver/remote_transport.go)
- [`runtime/internal/services/integration/provider.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/integration/provider.go)
- [`runtime/internal/services/integration/store.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/integration/store.go)
- [`runtime/internal/services/integration/service.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/integration/service.go)
- [`apps/harness/src-electron/integration-tools.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/integration-tools.ts)
- [`apps/harness/src-electron/session-provider.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/harness/src-electron/session-provider.ts)

<!-- nimi-docs: {"authority":["rule.nimi.sdks.feature-clients.r014"],"sources":["sdks/typescript/core/app/local-app-runtime-platform-ai-config.ts","sdks/typescript/core/ai/capability-configuration.ts","examples/sdk/03-ai-config.ts","app-tools/lib/app-ast-checks.mjs"]} -->

# Let users choose models for each feature

A notes App might use `main` for summaries and `embed` for search. Declare the slots in `nimi.app.yaml`, let users pick compatible models in **Nimi Center**, then pass the slot ID with each request. Runtime saves those choices as `AIConfig` and checks the revision on updates.

An App can reuse models and connectors the user has prepared in Home. Changing the summary model in your App leaves another App’s choices intact.

## Configuration scopes

Runtime separates three distinct `AIConfig` scopes so App settings never silently overwrite user-wide or LocalAgent preferences:

| Scope | Keying | Owned By / Modified Via | Notes |
| --- | --- | --- | --- |
| **Account Default** | Per signed-in account | Nimi Home settings | Default Local/Cloud/External choices used to seed newly installed or empty App slots. |
| **App Slot AIConfig** | Per `(app, slotId)` | Nimi Center (`<nimi-shell>`, `shell.openCenter`) and `client.aiConfig` | Default `slotId` is `'main'`. Valid slot IDs match `^[a-z][a-z0-9_-]{0,31}$`. Each App can declare multiple slots (for example, `main` for chat, `embed` for indexing, `vision` for image generation). |
| **Shared LocalAgent AIConfig** | Per signed-in account (shared by all LocalAgents) | Agent Center and `client.agentConfigure.sharedAIConfig` | All LocalAgents under an account share one configuration across fixed participation roles (`conversation.primary`, `memory.embedding`, `conversation.input.voice`, `conversation.output.voice`, `conversation.realtime`, `conversation.action.image`). |

## Show the model picker

In ordinary third-party Apps, **Nimi Center** (`@nimiplatform/app-shell`) owns the model picker UI. Place `<nimi-model-pill slot-id="main">` in your toolbar or inspect `shell.getSlotState(slotId)` before dispatching inference, and hand off to `shell.openCenter({ section: 'models', slotId })` whenever a slot is unset or not ready:

<<< ../../examples/sdk/03-ai-config.ts#slot-posture

Use `<nimi-model-pill>` or `shell.openCenter` in App code. App Tools blocks imports of `ModelConfigAIConfigSurface` and `AppModelConfigSurface`. Kit provides these controls for trusted hosts such as Home and Agent Center.

## Programmatic `client.aiConfig` operations

`NimiAppRuntimeClient['aiConfig']` exposes five owner-bound methods (Runtime derives the App identity from the verified session; no `appId` or account parameter is passed):

| Method | Purpose |
| --- | --- |
| `get({ slotId?, includeRecords? })` | Reads the current slot snapshot (`config`, `revision`, `effectiveSelections`, and optional `records` listing all slots for this App). |
| `seedFromAccountDefault({ slots })` | Populates empty declared slots from the user's Account Default in Runtime without touching slots that already have a configuration. |
| `listOptions(query)` | Lists validated Runtime options without exposing credentials or raw provider configs. |
| `overwrite({ slotId?, expectedRevision, capabilities })` | Atomically replaces all capability intents in the target slot using optimistic concurrency. |
| `deleteSlot({ slotId, expectedRevision })` | Deletes a named slot with optimistic revision checking. |

### 1. Seed empty slots from Account Default

Call `seedFromAccountDefault` on first run to initialize unset slots from the user's Account Default. Pass `routePolicy: 'local-only'` (mapped to Runtime `RoutePolicyConstraint.LOCAL_ONLY`) when a slot must never bind to a Cloud route:

<<< ../../examples/sdk/03-ai-config.ts#seed-defaults

The result reports `{ seededSlots, missingSlots }`. Any slot in `missingSlots` still needs user selection in Nimi Center (or local model preparation in Nimi Home).

### 2. Discover available options without secrets

`client.aiConfig.listOptions(query)` supports six query kinds:

- `{ kind: 'local-loadouts', capabilityContract, search? }` — Prepared local Loadouts and their readiness/verification state.
- `{ kind: 'cloud-connectors', capabilityContract, search? }` — Configured Cloud connectors (`connectorRef`, `provider`, `state`).
- `{ kind: 'cloud-targets', capabilityContract, connectorRef, search?, refreshLive? }` — Models available through a specific connector.
- `{ kind: 'external-executors', capabilityContract, search? }` — Configured local/LAN/cloud external executors (`ollama`, `comfyui_server`, `comfy_api_v2`).
- `{ kind: 'external-targets', capabilityContract, executorRef, search? }` — Target models or workflows exposed by an external executor.
- `{ kind: 'preset-voices', slotId? }` — Built-in voice presets available for speech synthesis on that slot.

<<< ../../examples/sdk/03-ai-config.ts#list-options

### 3. Atomically overwrite a slot with `expectedRevision`

Each capability entry (`NimiPortableAppAIConfigIntent`) declares:

- `capabilityContract`: Target contract ID such as `'text.generate'`, `'text.embed'`, `'image.generate'`, or `'audio.synthesize'`.
- `requiredFeatures`: Capability features required from the target model.
- `defaults` *(optional)*: Portable scenario defaults encoded as a Runtime protobuf `Struct` via `nimiRuntimeJsonToProtoStruct` from `@nimiplatform/sdk/ai` (distinct from host GPU/hardware parameters).
- `route`: Explicit route union:
  - `{ oneofKind: 'local', local: {} }` — Binds to the machine's active Local Loadout for that capability (never a raw file path).
  - `{ oneofKind: 'cloud', cloud: { connectorRef, target } }` — Binds to a configured Cloud connector and `CloudModelTarget`.
  - `{ oneofKind: 'external', external: { executorRef, targetRef } }` — Binds to an external executor target (for example, local Ollama or ComfyUI).

Because `overwrite` replaces the entire capability list for `(app, slotId)`, preserve unmodified capabilities and supply `current.revision` as `expectedRevision`:

<<< ../../examples/sdk/03-ai-config.ts#overwrite-slot

Check `result.outcome`:

- `'committed'`: Returns the persisted `config` and updated `revision`.
- `'conflict'` (`reasonCode: 'AI_CONFIG_REVISION_CONFLICT'`): Another tab or Nimi Center modified the slot first. Reload `result.config` and `result.revision` and present the change to the user instead of retrying blindly.

### 4. Delete an unused slot

Remove an obsolete App slot with `client.aiConfig.deleteSlot({ slotId, expectedRevision })`:

```ts
const current = await client.aiConfig.get({ slotId: 'draft-helper' });
const result = await client.aiConfig.deleteSlot({
  slotId: 'draft-helper',
  expectedRevision: current.revision,
});
if (result.outcome === 'conflict') {
  // Reload slot state and ask the user before deleting.
}
```

## `LOCAL_ONLY` route enforcement and fail-closed rules

When privacy or offline requirements dictate local execution, apply `'local-only'` (`RoutePolicyConstraint.LOCAL_ONLY`) in slot declarations, `seedFromAccountDefault`, or `createNimiLocalAppTextModel(client.ai, { slotId, routePolicy: 'local-only' })`. Runtime rejects any non-local binding before sending data off-machine.

Runtime also enforces fail-closed execution across all slots:

- No silent fallback from Local to Cloud (or synthetic `auto` route switching) when a model is unavailable.
- No per-request API key injection, provider override, or direct HTTP bypass.
- Missing configurations, unmet `requiredFeatures`, or unprepared local assets fail with typed `ReasonCode` errors (`AI_CONFIG_NOT_FOUND`, `AI_LOADOUT_NOT_CONFIGURED`, `AI_MODEL_NOT_READY`) that your App surfaces to the user.

## Source Basis

- [`.nimi/spec/sdks/feature-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/sdks/feature-clients.authority.yaml)
- [`sdks/typescript/core/app/local-app-runtime-platform-ai-config.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-ai-config.ts)
- [`sdks/typescript/core/ai/capability-configuration.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/capability-configuration.ts)
- [`examples/sdk/03-ai-config.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/03-ai-config.ts)
- [`app-tools/lib/app-ast-checks.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-ast-checks.mjs)
- [`kit/features/agent-center/src/components/AgentCenterAIConfigSection.tsx`](https://github.com/nimiplatform/nimi/blob/main/kit/features/agent-center/src/components/AgentCenterAIConfigSection.tsx)

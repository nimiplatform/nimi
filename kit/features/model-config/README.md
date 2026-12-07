# Kit Feature: Model Config

The public Nimi configuration presentation toolkit for canonical App AIConfig, shared LocalAgent AIConfig, and first-party machine Loadout surfaces. Every mount declares exactly one owner and consumer context.

## Public Surfaces

- `@nimiplatform/kit/features/model-config`
- `@nimiplatform/kit/features/model-config/headless`
- `@nimiplatform/kit/features/model-config/ui`

### Styling Requirements

Import Kit's Tailwind 4 stylesheet and a foundation theme in the same CSS compilation entry as `@import 'tailwindcss'` (see the package README's Theming section). Importing Kit CSS through a separate JavaScript entry can leave model-picker layout utilities uncompiled even when ordinary App styles work.

## Ownership Boundary

- **Kit owns**: Controlled presentation, draft interaction, and effective-resource projection.
- **Host injects**: Canonical reads, bounded options, and whole-object mutations.
- **Out of scope for Kit**: Kit never persists AIConfig, invents an owner, mutates machine selection from an App or Agent surface, or presents execution readiness.

### AIConfig Hub and Picker Flow

The AIConfig presentation provides the standard AI Model hub, capability detail, Active Model trigger, and Local/Cloud picker flow. A Host may open directly into an initial capability detail view while preserving Back navigation to the full hub.

- **Local selection**: Projects the owner's exact Loadout options.
- **Cloud / Connector selection**: Every covered App uses the same options manager:
  1. The user selects a Connector.
  2. Model Config requests that Connector's provider-model targets.
  3. A single Save atomically commits the exact `connectorRef` and `CloudModelTarget` (`provider`, `modelId`, `wireDialect`, `targetSource`, and optional `providerBindingId`).

If a reloaded intent has a missing or inconsistent exact target identity, it remains unconfigured and is never repaired by provider-name inference. The retired `core/model-config` scoped configuration ontology is not restored.

`AppModelConfigSurface` binds the editor to the connected Kit App session supplied by its host. It reads the current App AIConfig on entry and focus, lists options on that same scope, submits the revision-checked edit and refreshes the effective selection. The App owns navigation, account controls and the optional Home handoff.

Pass `allowedRoutes={['local']}` to offer only models on this device. Opening the editor preserves saved records. If a record contains a source outside the allowed routes, the user can change its routes or create an empty record. Copying the record’s settings or making it the default requires compatible routes. The App’s inference requests must also enforce its routing policy.

### Current-Machine Local Action

The React surface provides this action when the owner supports Local and its configuration has been read. Other renderers can import `runModelConfigCurrentMachineLocalAction` and `resolveModelConfigCurrentMachineLocalActionCopy` from `@nimiplatform/kit/features/model-config/headless`. The copy resolver supplies the same English and Chinese action labels and outcome messages.

For an App with `runtime.consume`, use the connected App session’s own AIConfig manager. Pass the complete snapshot returned by `get` for the record the user is editing, together with the App’s explicit capability contracts. In this example, `currentSnapshot` is the snapshot currently displayed by the editor.

```ts
const snapshot = currentSnapshot;
const manager = scope.client.aiConfig;
const result = await runModelConfigCurrentMachineLocalAction({
  capabilityContracts,
  capabilities: snapshot.config?.capabilities ?? [],
  revision: snapshot.revision,
  listOptions: (query) => manager.listOptions(query),
  onOverwrite: (input) => manager.overwrite(snapshot.record
    ? { ...input, record: { action: 'save', configRef: snapshot.record.configRef } }
    : input),
  isCurrent: () => !scope.signal.aborted && currentSnapshot === snapshot,
});
```

On `committed`, refresh the owner snapshot and effective selection. On `conflict`, retain `result.draftCapabilities` and present the returned current config and revision for review. `no-selection` and `no-change` complete without a write.

- Reads the current Local selection for every explicit contract exactly once.
- Withholds all mutations if any projection is unavailable or invalid.
- Preserves all existing intent fields except the selected covered routes, appending any missing selected intents in explicit order.
- Skips canonical no-ops and performs a single compare-and-swap overwrite when changes are valid.
- Never reads a global capability catalog or mutates Loadouts, Connectors, ModelAssets, another App, or another AIConfig owner.

## Verification

```bash
pnpm --filter @nimiplatform/kit build
pnpm --filter @nimiplatform/kit test
pnpm check:nimi-kit
```

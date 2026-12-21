# Edit model settings

## Open model settings from an App

Ordinary Apps with `runtime.consume` use [Nimi Center in App Shell](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md#opening-nimi-center) to edit their declared model slots. Mount `<nimi-shell></nimi-shell>` beside the App root. To open a slot from Settings, use its `slot_id` from `nimi.app.yaml`.

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

const shell = await waitForNimiShell();
shell.openCenter({ section: 'models', slotId: 'main' });
```

Omit `slotId` to open the models section. For an inline shortcut in Settings or an existing model picker, use `<nimi-model-pill slot-id="main"></nimi-model-pill>` with a declared ID.

## Kit editor for management views

Home uses `ModelConfigAIConfigSurface` to manage model settings. [Agent Center](../agent-center/README.md) uses it for shared LocalAgent settings that can affect multiple partners. Do not import this editor directly in ordinary App code.

### Public Surfaces

- `@nimiplatform/kit/features/model-config`
- `@nimiplatform/kit/features/model-config/headless`
- `@nimiplatform/kit/features/model-config/ui`

### Styling Requirements

Import Kit's Tailwind 4 stylesheet and a foundation theme in the same CSS compilation entry as `@import 'tailwindcss'` (see the [CSS example](../../README.md#2-theming--styling-setup)). Importing Kit CSS through a separate JavaScript entry can leave model-picker layout utilities uncompiled even when ordinary App styles work.

### Connect the editor

Supply current data, allowed options and a whole-object write operation. Kit handles display and draft interaction. Keep storage and execution checks with the client managing the configuration. A saved model choice still needs a successful request to demonstrate that it can run.

### AIConfig Hub and Picker Flow

The AIConfig presentation provides the standard AI Model hub, capability detail, Active Model trigger, and Local/Cloud picker flow. A Host may open directly into an initial capability detail view while preserving Back navigation to the full hub.

- **Local selection**: Projects the owner's exact Loadout options.
- **Cloud / Connector selection**: Every covered App uses the same options manager:
  1. The user selects a Connector.
  2. Model Config requests that Connector's targets through the owner's `listOptions`. Pass through `search` and `refreshLive` unchanged. Search reads cached results. Only the refresh action requests live discovery for the selected Connector.
  3. A single Save atomically commits the exact `connectorRef` and `CloudModelTarget` (`provider`, `modelId`, `wireDialect`, `targetSource`, and optional `providerBindingId`).

If a saved target is missing or inconsistent, leave it unconfigured. Ask the user to select a target again. A provider name alone cannot identify the right target.

Pass `allowedRoutes={['local']}` to offer only models on this device. The App's inference requests must also enforce its `routePolicy` constraint (`'local-only'`).

### Current-Machine Local Action

The React surface provides this action when the owner supports Local and its configuration has been read. Management views using another renderer can import `runModelConfigCurrentMachineLocalAction` and `resolveModelConfigCurrentMachineLocalActionCopy` from `@nimiplatform/kit/features/model-config/headless`. The copy resolver supplies the same English and Chinese action labels and outcome messages.

Pass the current owner's complete slot intents, revision and explicit capability contracts to the action. Bind option reads and the overwrite to that same owner and slot.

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

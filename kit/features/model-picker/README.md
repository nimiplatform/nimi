# Pick a model

Use Model Picker for a searchable list of candidates. The component returns a draft choice. To edit a saved App slot, open [Nimi Center in App Shell](../model-config/README.md#open-model-settings-from-an-app). Home and Agent Center use [Model Config](../model-config/README.md#kit-editor-for-management-views) for their management views.

## Build the selection flow

1. Supply typed candidates. You can show the Local and Cloud tabs while their data loads and add a control such as a Connector selector.
2. Let users search, filter, inspect details and choose a candidate. When the Connector changes, clear the draft as needed and reload that route's candidates.
3. Allow confirmation only for a candidate in the active route. Receive the typed selection and let the relevant editor decide whether to save it.

Actions can link to a management screen. The picker does not query Realm or Runtime, handle credentials or apply model settings or machine Loadouts.

## Public Surfaces

- `@nimiplatform/kit/features/model-picker`
- `@nimiplatform/kit/features/model-picker/headless`
- `@nimiplatform/kit/features/model-picker/ui`

## Verification

- `pnpm --filter @nimiplatform/kit build`
- `pnpm --filter @nimiplatform/kit test`
- `pnpm check:nimi-kit`

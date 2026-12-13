# Shared Generator Contract

`sdks/generators/generate.mjs` extracts Runtime proto, Realm OpenAPI, and
`config/sdks-error-codes.yaml` in memory and projects the TypeScript SDK
wire/client outputs under `sdks/typescript/core-generated/` and the behavior
fixtures under `sdks/conformance/fixtures/behavior-fixtures.json`.

Run `node sdks/generators/generate.mjs --check` from the repository root to compare the outputs without writing them. For a mismatch, check the [Runtime inputs](../runtime/) and [Realm schema path](../realm/) first.

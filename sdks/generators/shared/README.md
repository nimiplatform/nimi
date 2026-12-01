# Shared Generator Contract

`sdks/generators/generate.mjs` extracts Runtime proto, Realm OpenAPI, and
`config/sdks-error-codes.yaml` in memory and projects the TypeScript SDK
wire/client outputs under `sdks/typescript/core-generated/` and the behavior
fixtures under `sdks/conformance/fixtures/behavior-fixtures.json`.

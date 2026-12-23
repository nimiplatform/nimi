# Build with the Nimi SDK

Choose the entry that matches your project.

- **A TypeScript app** — [Use the active Nimi session](typescript/README.md) to call a model, store an app result or discover an authorized operation. For a working UI, try [Hello Nimi Notes](../examples/apps/hello-nimi-app/).
- **An existing Vercel AI SDK 7 project** — [Connect the adapter](typescript/adapters/vercel-ai/README.md) and keep your tool handlers and streaming UI.
- **A website with its own accounts** — [Link a website identity to Nimi](../examples/remote-runtime-web/) and connect the browser to the user's PC.
- **An authorized backend or CLI** — [Construct a standalone client](../examples/integrations/standalone-runtime-realm.ts). Protected app operations require a verified app session.

## Packages & Directories

| Path | Package / Role | Notes |
| :--- | :--- | :--- |
| [`sdks/typescript`](typescript/README.md) | `@nimiplatform/sdk` | Sole maintained SDK in this repository. Covers App-scoped Runtime clients, standalone Runtime and Realm clients, AI model bindings, feature clients, and test helpers. |
| [`sdks/typescript/adapters/vercel-ai`](typescript/adapters/vercel-ai/README.md) | `@nimiplatform/sdk-adapter-vercel-ai` | Independent adapter bridging `@nimiplatform/sdk` to Vercel AI SDK 7 (`ai@^7`, `@ai-sdk/provider@^4`). |
| [`sdks/generators`](generators/runtime/README.md) | Code generation scripts | Generates TypeScript types and wire bindings from `proto/runtime/v1/` and the Realm OpenAPI schema. Do not hand-edit generated outputs. |
| `sdks/conformance` | Conformance runner | Validates typed-core SDK contracts against shared fixtures. |

## Other languages

The maintained SDK is TypeScript. For protocol work in other languages, start with the [Runtime Protobuf definitions](../proto/README.md) or the published Realm OpenAPI specification. Generated bindings do not grant access to protected services.

## Code Generation & Conformance

Run from the repository root:

```bash
# Regenerate TypeScript Runtime and Realm bindings
node sdks/generators/generate.mjs

# Verify generated code matches current schemas
node sdks/generators/generate.mjs --check

# Run the TypeScript typed-core conformance suite
node sdks/conformance/run.mjs --language typescript --profile typed-core
```

> [!NOTE]
> Realm OpenAPI generation reads `config/realm-openapi-source.json` from the repository root, or the file pointed to by `NIMI_REALM_OPENAPI_PATH`. Generation fails closed if the canonical schema is missing.

## Further Reading

- App shell integration (`@nimiplatform/app-shell`): [`packages/app-shell/README.md`](../packages/app-shell/README.md)
- SDK recipes and runnable apps: [`examples/README.md`](../examples/README.md)
- Platform SDK documentation: [`https://docs.nimi.ai/sdk/`](https://docs.nimi.ai/sdk/)

# Realm Generator

Realm TypeScript clients and runtime carrier metadata are generated from the OpenAPI source declared in `config/realm-openapi-source.json` (with relative paths resolved from the repo root). If that file is unavailable in your current worktree, set `NIMI_REALM_OPENAPI_PATH` to the canonical OpenAPI file before running the generator.

If the generator reports `realm_spec_fallback`, check that the OpenAPI file is readable. Full client generation stops before writing files when the schema is missing. The Realm specification tables alone cannot generate the client.

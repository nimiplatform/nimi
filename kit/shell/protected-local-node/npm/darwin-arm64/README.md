# @nimiplatform/kit-protected-local-darwin-arm64

Use `@nimiplatform/kit/shell/electron/main` to load this host-only Node-API binary. It connects Desktop and local Apps to Runtime through fixed filesystem Unix domain sockets. Renderer code cannot select an endpoint, read a portable token or invoke arbitrary RPCs.

## Signing and Runtime Admission

Choose a build profile before signing. The local development and production profiles are mutually exclusive.

- A production build requires the compile-time Developer ID team.
- A local build requires an ad hoc signature and uses no Team ID. Runtime checks the live audit-token peer, root-owned fixed executable path, exact signing identifier, strict SecCode identity, ad hoc signature class, hardened runtime and process exit or execution changes. It does not use release trust records or prerecorded hashes.

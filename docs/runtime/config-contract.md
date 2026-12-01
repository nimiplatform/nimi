# Runtime Configuration Contract

Runtime configuration and product-level control are strictly separated across distinct planes:

- The authoritative Product Control record `nimi.json` declares `dataRoot.path`: `%USERPROFILE%\.nimi\nimi.json` on Windows and `~/.nimi/nimi.json` on macOS.
- System-protected locations (such as `%ProgramData%\Nimi\Runtime\Protected` on Windows) store internal daemon credentials, session states, and verification proofs.
- Runtime strictly conforms to the storage roots established by Product Control, ensuring consistency and safety across all platform surfaces.

## Production Data Directory Structure

In standard production environments, all critical local assets reside under the declared `dataRoot`:

```text
<dataRoot>/models         # Local model weights and GGUF files
<dataRoot>/dependencies   # Inference engine libraries and hardware accelerators
<dataRoot>/environments   # Execution sandboxes and virtual environments
<dataRoot>/apps/packages  # Reusable Nimi App packages
<dataRoot>/core           # Installed account, session, and App data
<dataRoot>/dev/<realm>    # Private state per source development Realm
<dataRoot>/logs           # Rotating daemon logs
<dataRoot>/audit          # Local audit projections (not the protected security ledger)
```

Durable Runtime audit rows live in Runtime's state store under `<dataRoot>/core` (or `<dataRoot>/dev/<realm>` in source development), while the system-protected security ledger remains in the service-owned protected state root (such as `%ProgramData%\Nimi\Runtime\Protected` on Windows) and must not be manually relocated. For request tracing and diagnostics, see [Local Audit and Security Logs](/runtime/audit-local#investigate-a-failed-request).

## Nonproduction Portable Mode

For automated testing or isolated developer sandboxing, developers can supply a custom configuration via the `NIMI_RUNTIME_CONFIG_PATH` environment variable:
- **Strict Validation**: The target configuration must conform strictly to the active schema.
- **Credential Protection**: Portable files configure non-sensitive test parameters and port assignments; provider credentials remain safeguarded in protected local storage.

## Atomic Writes and Controlled Reloading

- **Atomic File Writes**: Configuration mutations write to temporary buffers and rename atomically to prevent corruption during unexpected shutdowns.
- **Controlled Application**: Configuration parameters are loaded and validated at startup; modifications take effect upon daemon restart.

## Source Basis

- [`.nimi/spec/runtime/protected-session.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/protected-session.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)

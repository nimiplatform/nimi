# Start Runtime and check its configuration

For an App in development, open Nimi Home and turn on [Developer Mode](/start/install). For the installed Windows service or a source checkout, choose the matching startup path below.

To change where product data lives, use the data root in `nimi.json`. Production Runtime uses OS-protected service-owned configuration; for isolated non-production or test runs, pass an explicit portable JSON file via `NIMI_RUNTIME_CONFIG_PATH` or set `NIMI_RUNTIME_*` environment variables and restart Runtime. Keeping configuration separate from `nimi.json` avoids moving a user’s data when testing portable settings.

## Startup & Supervision Paths by Platform

| Environment | Entry Point | Supervision & Log Surface |
| --- | --- | --- |
| **Installed Windows (x64)** | Windows fixed service (`nimi start`, `nimi stop`, `nimi status`) | Managed by the Windows Service Control Manager under the fixed service identity. `nimi serve` is the service launcher entry only—do not run it in an ordinary user shell. |
| **Installed macOS (arm64)** | Nimi Desktop Home | Desktop supervises the local Runtime daemon directly; Windows-only service-controller commands (`nimi start`, `stop`, `status`, `health`, and service checks in `doctor`) return unavailable on macOS and Linux builds. |
| **Monorepo Source Development (macOS arm64 / Windows x64)** | `pnpm dev:runtime` (`scripts/dev-runtime.mjs`) | Runs `nimi-source-supervisor` in the current user session and streams logs directly to the terminal (Linux is unsupported and fails closed with `source-runtime-platform-unsupported`). Connects to official Realm by default; pass `-- --realm local` to pair with a local Realm and `pnpm dev:desktop -- --realm local`. |

## Public `nimi` CLI Reference

Run `nimi <command> --help` for full flag details. Separate CLI commands into three distinct scopes: **cross-platform version inspection**, **explicit portable configuration** (requiring `NIMI_RUNTIME_CONFIG_PATH`), and **Windows-only installed service control**.

| Command | Availability | Purpose |
| --- | --- | --- |
| `nimi version` | Cross-platform (all OS builds) | Displays the Runtime binary version. |
| `nimi config init [--force --json]` | Cross-platform (requires explicit `NIMI_RUNTIME_CONFIG_PATH`) | Initializes a valid schema v1 non-production portable configuration file atomically (`0600`). |
| `nimi config get [--json]` | Cross-platform (requires explicit `NIMI_RUNTIME_CONFIG_PATH`) | Prints the resolved Runtime configuration for the explicit config file. |
| `nimi config set [--stdin\|--file PATH] [--set k=v ...] [--unset k ...] [--json]` | Cross-platform (requires explicit `NIMI_RUNTIME_CONFIG_PATH`) | Validates and atomically updates configuration fields. |
| `nimi config validate [--json]` | Cross-platform (requires explicit `NIMI_RUNTIME_CONFIG_PATH`) | Validates the explicit configuration file and reports schema or contract errors; fails if `NIMI_RUNTIME_CONFIG_PATH` is unset. |
| `nimi serve` | Production service launcher | Enters the production daemon lifecycle under the installed fixed service identity. |
| `nimi start [--timeout 15s] [--json]` | Windows fixed service only | Starts the installed Windows Runtime service. |
| `nimi stop [--timeout 10s] [--json]` | Windows fixed service only | Stops the installed Windows Runtime service cleanly (no `--force` flag). |
| `nimi status [--json]` | Windows fixed service only | Reports installed fixed-service state (`service-running` or `stopped`); exits non-zero on macOS/Linux. |
| `nimi health [--json]` | Windows fixed service only | Queries the Windows protected service controller (`service-running` or `stopped`); exits non-zero on macOS/Linux where Desktop supervises Runtime directly. Service health alone does not verify account login or AI capability readiness. |
| `nimi doctor [--json] [--acknowledge-job-isolation PATH]` | Windows fixed service (plus cross-platform `--acknowledge-job-isolation PATH`) | Queries the Windows protected service controller along with binary/config/SDK checks; exits non-zero on macOS/Linux unless used only for `--acknowledge-job-isolation PATH`. |
| `nimi logs` | Unavailable on all builds | Protected service logs are intentionally not exposed through the CLI; for source dev, read the terminal running `pnpm dev:runtime`. |

From the monorepo root, convenience scripts wrap common Go CLI and daemon actions:

```sh
# Cross-platform binary version check
pnpm runtime:cmd -- version

# Explicit non-production portable config validation (NIMI_RUNTIME_CONFIG_PATH is required)
NIMI_RUNTIME_CONFIG_PATH=/tmp/nimi-runtime-dev.json pnpm runtime:config:init
NIMI_RUNTIME_CONFIG_PATH=/tmp/nimi-runtime-dev.json pnpm runtime:config:validate
NIMI_RUNTIME_CONFIG_PATH=/tmp/nimi-runtime-dev.json pnpm runtime:config:get

# Start the source development supervisor on macOS arm64 / Windows x64 (official Realm by default)
pnpm dev:runtime

# Windows-only installed fixed-service checks (exit non-zero on macOS/Linux)
pnpm runtime:health
pnpm runtime:cmd -- doctor
```

On Windows source builds, `pnpm runtime:start`, `pnpm runtime:stop`, and `pnpm runtime:status` build the daemon binary and invoke the corresponding Windows service commands. Internal worker subcommands (`managed-image-backend`, `ort-worker`, `sherpa-worker`) and macOS protected-state helpers (`macos-protected-state-{provision,status,reset}`) are invoked by Runtime or Desktop installers rather than directly by App developers.

## Product Control & `<dataRoot>` Directory Layout

Product Control (`nimi.json`) is the sole owner of `dataRoot.path`:

- **macOS:** `~/.nimi/nimi.json`
- **Windows:** `%USERPROFILE%\.nimi\nimi.json`

Service-owned protected credentials, session keys, and the security ledger live in an OS-protected root (for example `%ProgramData%\Nimi\Runtime\Protected` on Windows) and must never be relocated into user-writable config files.

Under the active `<dataRoot>`, Runtime manages seven canonical roots plus environment state partitions (`runtime/internal/config/data_plane.go`):

```text
<dataRoot>/
├── models/         # Verified local model weights (GGUF, safetensors, etc.)
├── dependencies/   # Downloaded runtime packages (CUDA, Python/uv, engine archives)
├── environments/   # Nimi-managed executable environments & isolated workers
├── apps/           # Installed Nimi App package data (apps/packages)
├── accounts/       # Principal-scoped account data
├── core/           # Installed formal account, session, App, and audit state
├── dev/<realm>/    # Isolated state per source-development Realm (official | local)
├── logs/           # Rotating operational daemon logs
└── audit/          # Local audit data outputs (distinct from the protected security ledger)
```

## Configuration Schema (`FileConfig`)

Runtime resolves configuration with strict three-level precedence: **environment variable > portable JSON config file > built-in default**. Configuration is loaded and validated once at daemon startup; changes take effect after restart. Writes use atomic temporary-file sync + rename (`0600`).

### Portable Configuration Rule

To test or run an isolated non-production configuration, point `NIMI_RUNTIME_CONFIG_PATH` to an explicit JSON file path (there is no automatic `~/.nimi/runtime/config.json` discovery, and pointing `NIMI_RUNTIME_CONFIG_PATH` at `~/.nimi/runtime/config.json` is rejected).

::: warning Product Control-Owned Fields Are Forbidden in Portable Config
Portable configuration files loaded via `NIMI_RUNTIME_CONFIG_PATH` **fail closed** if they contain `dataRootRef` or any `managedRoots.*` key (`models`, `dependencies`, `environments`, `apps`, `accounts`, `logs`, `audit`). Data root selection belongs exclusively to Product Control (`dataRoot.path` in `nimi.json`).
:::

### Example Portable `config.json`

All top-level runtime keys are flat (`schemaVersion: 1`). Cloud provider credentials and endpoints are managed through Desktop Home Connectors (not portable files); `nimi config set` rejects any `providers.*` mutation.

```json
{
  "schemaVersion": 1,
  "shutdownTimeoutSeconds": 10,
  "localService": {
    "enabled": true,
    "mode": "desktop-local"
  },
  "aiHttpTimeoutSeconds": 30,
  "globalConcurrencyLimit": 8,
  "perAppConcurrencyLimit": 2,
  "idempotencyCapacity": 10000,
  "auditRingBufferSize": 20000,
  "localAuditCapacity": 5000,
  "sessionTtlMinSeconds": 60,
  "sessionTtlMaxSeconds": 86400,
  "logLevel": "info",
  "auth": {
    "jwt": {
      "issuer": "https://realm.nimi.ai",
      "audience": "nimi-runtime",
      "jwksUrl": "https://realm.nimi.ai/api/auth/jwks",
      "revocationUrl": "https://realm.nimi.ai/api/auth/sessions/introspect"
    },
    "account": {
      "realmBaseUrl": "https://realm.nimi.ai",
      "realmRealtimeUrl": "https://realm.nimi.ai"
    }
  },
  "engines": {
    "llama": {
      "enabled": true,
      "version": "b12823",
      "port": 1234
    },
    "speech": {
      "enabled": false,
      "version": "0.1.0",
      "port": 8330
    }
  },
  "scheduling": {
    "diskDenialThresholdBytes": 524288000,
    "slowdownRamThresholdBytes": 2147483648,
    "slowdownVramThresholdBytes": 1073741824,
    "slowdownDiskThresholdBytes": 2147483648,
    "preemptionOccupancyPercent": 75
  }
}
```

Validation bounds enforced by `ValidateFileConfig`:

- `schemaVersion`: must equal `1`.
- `localService`: when present, requires both `enabled` and `mode: "desktop-local"`.
- `shutdownTimeoutSeconds`: `1..600` (default `10`).
- `aiHttpTimeoutSeconds`: `1..600` (default `30`).
- `globalConcurrencyLimit`: `1..256` (default `8`); `perAppConcurrencyLimit`: `1..128` (default `2`, must be `<= globalConcurrencyLimit`).
- `sessionTtlMinSeconds`: `1..86400` (default `60`); `sessionTtlMaxSeconds`: `1..604800` (default `86400`, must be `>= sessionTtlMinSeconds`).
- `idempotencyCapacity`, `auditRingBufferSize`, `localAuditCapacity`: `1..1000000`.
- `auth.jwt`: all four fields (`issuer`, `audience`, `jwksUrl`, `revocationUrl`) must be supplied together or omitted together.
- `engines.{llama,speech}.port`: `1..65535`.

## Active `NIMI_RUNTIME_*` Environment Variables

| Variable | JSON Field Equivalent | Default | Purpose |
| --- | --- | --- | --- |
| `NIMI_RUNTIME_CONFIG_PATH` | — | *(none)* | Explicit path to a portable non-production JSON config file. |
| `NIMI_RUNTIME_LOG_LEVEL` | `logLevel` | `info` | Minimum log level (`debug`, `info`, `warn`, `error`). |
| `NIMI_RUNTIME_SHUTDOWN_TIMEOUT` | `shutdownTimeoutSeconds` | `10s` | Go duration string for graceful shutdown (e.g. `15s`). |
| `NIMI_RUNTIME_AI_HTTP_TIMEOUT_SECONDS` | `aiHttpTimeoutSeconds` | `30` | HTTP timeout in seconds for upstream AI provider requests. |
| `NIMI_RUNTIME_GLOBAL_CONCURRENCY_LIMIT` | `globalConcurrencyLimit` | `8` | Maximum concurrent AI requests across all Apps. |
| `NIMI_RUNTIME_PER_APP_CONCURRENCY_LIMIT` | `perAppConcurrencyLimit` | `2` | Maximum concurrent AI requests per App. |
| `NIMI_RUNTIME_IDEMPOTENCY_CAPACITY` | `idempotencyCapacity` | `10000` | In-memory idempotency LRU capacity. |
| `NIMI_RUNTIME_AUDIT_RING_BUFFER_SIZE` | `auditRingBufferSize` | `20000` | In-memory audit ring buffer capacity. |
| `NIMI_RUNTIME_LOCAL_AUDIT_CAPACITY` | `localAuditCapacity` | `5000` | Local runtime audit buffer capacity. |
| `NIMI_RUNTIME_SESSION_TTL_MIN_SECONDS` | `sessionTtlMinSeconds` | `60` | Minimum admitted session TTL. |
| `NIMI_RUNTIME_SESSION_TTL_MAX_SECONDS` | `sessionTtlMaxSeconds` | `86400` | Maximum admitted session TTL. |
| `NIMI_RUNTIME_ALLOW_LOOPBACK_PROVIDER_ENDPOINT` | — | `false` | Allows non-TLS HTTP to loopback provider endpoints during local testing. |
| `NIMI_RUNTIME_AUTH_JWT_{ISSUER,AUDIENCE,JWKS_URL,REVOCATION_URL}` | `auth.jwt.*` | `""` | Atomic JWT verification and revocation introspection group. |
| `NIMI_RUNTIME_ACCOUNT_REALM_BASE_URL` | `auth.account.realmBaseUrl` | `NIMI_REALM_URL` | Realm API origin used for OAuth discovery and brokering. |
| `NIMI_RUNTIME_ACCOUNT_REALM_REALTIME_URL` | `auth.account.realmRealtimeUrl` | `NIMI_REALTIME_URL` | Runtime-private Realm realtime origin. |
| `NIMI_RUNTIME_ACCOUNT_{AUTHORIZATION,TOKEN}_URL` | `auth.account.{authorizationUrl,tokenUrl}` | `""` | Explicit OAuth endpoint overrides for staging/test environments. |
| `NIMI_RUNTIME_ENGINE_LLAMA_{ENABLED,VERSION,PORT}` | `engines.llama.*` | `false`, `b12823`, `1234` | Managed `llama.cpp` execution host supervisor parameters. |
| `NIMI_RUNTIME_ENGINE_SPEECH_{ENABLED,VERSION,PORT}` | `engines.speech.*` | `false`, `0.1.0`, `8330` | Managed speech engine supervisor parameters. |
| `NIMI_RUNTIME_ENGINE_MANAGED_IMAGE_BACKEND_SOURCE` | — | `""` | Runtime-private selector for the managed image backend archive source. |
| `NIMI_RUNTIME_SCHEDULING_DISK_DENIAL_THRESHOLD_BYTES` | `scheduling.diskDenialThresholdBytes` | `524288000` (500 MiB) | Free disk threshold below which scheduling denies new heavy jobs. |
| `NIMI_RUNTIME_SCHEDULING_SLOWDOWN_{RAM,VRAM,DISK}_THRESHOLD_BYTES` | `scheduling.slowdown*ThresholdBytes` | 2 GiB / 1 GiB / 2 GiB | Free memory/disk thresholds that signal `slowdown_risk`. |
| `NIMI_RUNTIME_SCHEDULING_PREEMPTION_OCCUPANCY_PERCENT` | `scheduling.preemptionOccupancyPercent` | `75` | Global slot occupancy threshold signaling `preemption_risk`. |
| `NIMI_RUNTIME_CLOUD_<PROVIDER>_{BASE_URL,API_KEY}` | — | `""` | Non-production/dev cloud provider overrides for 13 canonical IDs (`DASHSCOPE`, `DEEPSEEK`, `GEMINI`, `GLM`, `KIMI`, `MINIMAX`, `MIMO`, `NIMILLM`, `OPENAI`, `OPENAI_COMPATIBLE`, `OPENROUTER`, `VOLCENGINE`, `VOLCENGINE_OPENSPEECH`). Production uses Desktop Home Connectors. |

## Retired Environment Variables & JSON Keys (Fail-Closed)

Runtime refuses to start if any retired routing, ambient endpoint, or remote catalog override variable is set in the environment or config file (`runtime/internal/config/load.go`, `file_config_io.go`):

- **Retired execution routing & ambient local endpoints:** `NIMI_RUNTIME_DEFAULT_LOCAL_TEXT_MODEL`, `NIMI_RUNTIME_DEFAULT_CLOUD_PROVIDER`, `NIMI_RUNTIME_LOCAL_LLAMA_{BASE_URL,API_KEY}`, `NIMI_RUNTIME_LOCAL_MEDIA_{BASE_URL,API_KEY}`, `NIMI_RUNTIME_LOCAL_SPEECH_{BASE_URL,API_KEY}`, `NIMI_RUNTIME_LOCAL_AI_{BASE_URL,API_KEY}`, and `NIMI_RUNTIME_ENGINE_MEDIA_{ENABLED,VERSION,PORT}` (plus JSON keys `defaultLocalTextModel`, `defaultCloudProvider`, `providers.local`, `providers.<id>.defaultModel`, `engines.media`, `grpcAddr`, `httpAddr`, `usageStatsBufferSize`, nested `runtime`, and `auth.developerRegistration`).
- **Retired remote/custom catalog overrides:** `NIMI_RUNTIME_MODEL_CATALOG_REMOTE_ENABLED`, `NIMI_RUNTIME_MODEL_CATALOG_REMOTE_URL`, `NIMI_RUNTIME_MODEL_CATALOG_REFRESH_INTERVAL`, `NIMI_RUNTIME_MODEL_CATALOG_CACHE_PATH`, and `NIMI_RUNTIME_MODEL_CATALOG_CUSTOM_DIR` (and their JSON equivalents).

Clear any of these variables before starting Runtime; execution targets are configured through `AIConfig`, machine Loadouts, Cloud Connectors, or registered External Executors.

## Related Documentation

- [Development Environment Setup](/start/install)
- [Troubleshooting](/start/troubleshooting)
- [Local Audit & AI Activity Observability](/runtime/audit-local)

## Source Basis

- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/protected-session.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/protected-session.authority.yaml)
- [`runtime/cmd/nimi/usage_text.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/cmd/nimi/usage_text.go)
- [`runtime/cmd/nimi/runtime_health_commands.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/cmd/nimi/runtime_health_commands.go)
- [`runtime/cmd/nimi/doctor_commands.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/cmd/nimi/doctor_commands.go)
- [`runtime/internal/daemonctl/protected_service_controller_stub.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/daemonctl/protected_service_controller_stub.go)
- [`runtime/internal/config/types.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/types.go)
- [`runtime/internal/config/load.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/load.go)
- [`runtime/internal/config/file_config_io.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/file_config_io.go)
- [`runtime/internal/config/data_plane.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/config/data_plane.go)
- [`scripts/dev-runtime.mjs`](https://github.com/nimiplatform/nimi/blob/main/scripts/dev-runtime.mjs)

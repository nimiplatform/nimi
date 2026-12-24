# @nimiplatform/nimi

This package selects the `nimi` Runtime binary for the current OS and architecture. It is prepared for a future npm release. Use the desktop installer or a source build for now.

Building an app? The [App Tools CLI](https://docs.nimi.ai/start/create-an-app) creates projects and launches them in Nimi Home. The `nimi` executable below manages Runtime tasks.

## How to Get `nimi` Today

- **Desktop Home and Runtime** — [Download Nimi](https://nimi.ai/download) for a supported computer. Install independent Apps separately from the [App directory](https://nimi.ai/apps/).
- **Build from source** (from this repository root):

```bash
pnpm build:runtime
./dist/nimi version
```

Or run the Go CLI directly without a separate build step:

```bash
pnpm runtime:cmd -- version
```

For scripts, use `version` to verify the executable. Running `./dist/nimi --help` directly prints usage and exits with status 2. The `go run` wrapper reports that as a failed command.

## Cross-platform commands

- `nimi version` — Print Runtime and build version information
- `nimi config validate` / `nimi config get --json` — Inspect and validate portable Runtime configuration (requires an explicit config path such as `NIMI_RUNTIME_CONFIG_PATH` when validating outside an installed layout)
- `nimi serve` — Daemon entry for the service launcher. For development, follow the [source setup](https://github.com/nimiplatform/nimi/blob/main/LOCAL_DEVELOPMENT.md).

Note: `nimi start`, `stop`, `status`, `doctor`, and `health` control the installed Windows Runtime service and return unsupported on macOS/Linux builds.

## Prepared Platform Targets

Once published to npm, platform binaries are structured to install via `optionalDependencies`:

- macOS: `darwin-arm64`, `darwin-x64`
- Linux: `linux-arm64`, `linux-x64`
- Windows: `win32-x64`, `win32-arm64`

## Documentation & License

- Runtime reference: [`runtime/README.md`](https://github.com/nimiplatform/nimi/blob/main/runtime/README.md)
- Platform docs: [https://docs.nimi.ai](https://docs.nimi.ai)
- Repository: [https://github.com/nimiplatform/nimi](https://github.com/nimiplatform/nimi)
- License: [Apache-2.0](https://github.com/nimiplatform/nimi/blob/main/licenses/Apache-2.0.txt)

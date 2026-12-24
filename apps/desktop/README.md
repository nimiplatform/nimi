# Nimi Desktop

This Electron project runs the installed Nimi Home. Trace a model choice, launch a `managed-web` or `native` App, or open a task from its activity notification. Home supervises App windows, Runtime executes AI requests and Realm supplies account identity.

[User guide](NIMI_APP.md) · [中文使用说明](NIMI_APP.zh.md)

To build an independent App, start with [App Tools](../../app-tools/README.md) and a compatible Home. To work on the host itself, follow the [macOS and Windows source setup](../../LOCAL_DEVELOPMENT.md).

## Development

### Prerequisites & Launch

By default source builds use the official Realm and can affect real account data. Run commands from the repository root.

```bash
pnpm doctor:dev -- --host source --realm official
```

[Check the observed host](../../LOCAL_DEVELOPMENT.md#3-check-reuse-before-launching-pnpm-doctordev). If the matching Home window is already open, use it. To inspect Go logs in a dedicated terminal, start `pnpm dev:runtime -- --realm official` before Home if no Runtime is running. For a local Realm, replace `official` with `local` in the diagnostic and both launch commands.

To launch Home and start or reuse a matching Runtime, run the following command.

```bash
pnpm dev:desktop -- --realm official
```

`pnpm dev:desktop` prepares workspace SDK/Kit dependencies, builds the Electron main process, starts the renderer dev server on `127.0.0.1:1420`, and enables loopback CDP on port `9333` (override with `--cdp-port <port>`, or disable with `--no-cdp`).

Once Home opens, complete sign-in in your default browser. For a local App, enable **Settings → Developer Mode**, start the App from its project and confirm the registration in Home.

### Validation & Testing

Run the relevant checks from the repository root.

```bash
# TypeScript type checking
pnpm --filter @nimiplatform/desktop typecheck

# ESLint
pnpm --filter @nimiplatform/desktop lint

# Unit and integration test suite
pnpm --filter @nimiplatform/desktop test

# i18n quality checks
pnpm --filter @nimiplatform/desktop run test:quality
```

## Configuration

[The development profile resolver](../../app-tools/lib/development-environment.mjs) reads the root `.env` first. Shell variables override those values, and `--realm` takes precedence over both.

| Setting | Impact |
| --- | --- |
| `NIMI_DEV_REALM` | Use `official` (default) or `local`. The default uses `https://realm.nimi.ai`, `https://nimi.ai` and environment ID `production`. |
| Local profile overrides | `NIMI_DEV_REALM_URL`, `NIMI_DEV_REALTIME_URL`, `NIMI_DEV_WEB_URL` and `NIMI_DEV_REALM_ENVIRONMENT_ID` default to `http://127.0.0.1:3002`, `http://127.0.0.1:3003`, `http://localhost:3000` and `dev`. Use HTTPS outside localhost and 127.0.0.1. |
| `NIMI_REALM_URL` and `NIMI_WEB_URL` | The launcher supplies these from the resolved development profile, ignoring their values in `.env`. |
| `NIMI_RUNTIME_MANAGER_WEB_URL` | Override the base URL for a separately deployed HTTPS manager at `/account/runtime`. Loopback URLs only support local previews. Account security stays on `NIMI_WEB_URL`. |

In **Integrations → Authorize apps**, Web and Electron registrations for the same development project appear separately. Grant the intended operations to the correct registration.

### Trace a model choice

1. In Home, prepare a local model or connect a cloud provider or external executor.
2. In a compatible App, open Nimi Center and choose a model. Account defaults can seed empty slots.
3. Send a request. Runtime resolves and validates the selected resource at execution time. A catalog listing or a saved model preference alone cannot establish readiness.

Compare [handing off work](src/shell/renderer/features/home/home-omni-composer.tsx), [granting integration permissions](src/shell/renderer/features/integrations/integrations-panel.tsx) and [opening an activity](src/shell/renderer/features/system-entry/system-entry-activity-owner.ts). Opening an activity grants no permission to perform an operation in the source App.

## Packaging & Local Service

For local testing, build a development layout from the repository root.

```bash
# macOS (Apple Silicon)
pnpm build:macos:electron:layout

# Windows (x64)
pnpm build:windows:electron:layout
```

For signed macOS packages or the Windows installer and its signed identity,
follow the [product release instructions](../../scripts/release/PRODUCT-RELEASE.md).
The Windows build writes the complete candidate to `.nimi/local/windows-product/<version>/`.

To verify installation and the local service on macOS, build a signed package with `pnpm build:macos:release`, quit running Nimi instances, and test through the standard installer and uninstaller for the same installation slot.

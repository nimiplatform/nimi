# Home and Electron Apps

Launch Home through its guarded Desktop script. For `managed-web` and `native` Apps, use the App's guarded Desktop-supervised Electron entry (`nimi-app dev` where declared). Use the matching product's renderer and permissions. Home CDP covers Home, including trusted management pages. A direct Vite renderer or Home's target cannot verify an App.

## Continue an existing App registration

For launchers supporting development registrations, list them with `--list-registrations` and select the exact current one with `--resume <selector>`. Refresh the list after Desktop restarts. An expired selector does not imply data loss. When registrations exist, plain dev needs a selection and non-interactive reuse requires `--resume`. Reserve `--new-registration` for explicitly separate App data. Never create one to work around a rejected resume.

## Inspect the right window

- Use only the development session's loopback CDP. Generic `nimi-app dev` prints an ephemeral port and may use `NIMI_APP_DEV_CDP_PORT` from the project's `.env`. For a stable port, use `pnpm --filter <app-package> dev -- --cdp-port <free-port>` where supported.
- Repository [launchers](../../../../scripts/lib/dev-app-launch.mjs) default to `pnpm dev:desktop` (9333), `dev:zhiyu` (9334), `dev:lab` (9335), `dev:avatar` (9336) and `dev:harness` (9337). `--cdp-port` takes precedence and `--no-cdp` disables CDP. Do not add alternative defaults.
- Use CDP for renderer controls and Computer Use for native windows, system dialogs and behavior CDP cannot cover.
- Preserve native sizing. Resize the window through its owner UI for responsive checks. Avoid fixed Playwright viewports and `Emulation.setDeviceMetricsOverride` in ordinary acceptance. If emulation is required, call `Emulation.clearDeviceMetricsOverride` in `finally` before disconnecting, restore other test overrides and verify that the renderer fills the native content area.

## Check the affected shell

- For `managed-web`, verify host injection of `#nimi-shell-bootstrap` and `/__nimi/shell/.../shell.js` without bundling `@nimiplatform/app-shell/runtime`. Verify the Nimi Center edge handle or the App’s alternate entry, connection details and any declared `<nimi-model-pill slot-id="...">` in Shadow DOM. Check that the App does not duplicate connection status in its chrome.
- For `native` Apps, verify the App-owned Electron main process calls `configureNimiElectronAppHostProfile(app)` first and the renderer registers `@nimiplatform/app-shell/runtime`.

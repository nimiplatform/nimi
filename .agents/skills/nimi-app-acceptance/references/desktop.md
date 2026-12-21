# Home and Electron Apps

Launch Home through its guarded Desktop script. For `managed-web` and `native` Apps, use the App's guarded Desktop-supervised Electron entry (`nimi-app dev` where declared). Use the matching product's renderer and permissions. Home CDP covers Home, including trusted management pages. A direct Vite renderer or Home's target cannot verify an App.

## Continue an existing App registration

Run `pnpm exec nimi-app dev --list-registrations` inside the original App checkout. Use `pnpm exec nimi-app dev --resume <selector>` for the matching registration. Refresh the list after Desktop restarts. An expired selector does not imply data loss.

An environment allows one active development project per App. An empty list in a different checkout does not establish that the previous registration is gone. Check Home for the original entry, even if its directory has moved. For an authorized project switch, confirm the exact old registration and data to keep, then remove that registration in Home before starting the new project. The new subject needs its own approval. Never use a matching App ID, a new registration or a package uninstall to bypass a rejected resume.

For installed Apps, verify the current source before changing it. Switching between a verified package and a local import requires uninstalling the previous package. Keep development registrations separate. Test same-source updates in place.

## Inspect the right window

- Use only the development session's loopback CDP. Generic `nimi-app dev` prints an ephemeral port and may use `NIMI_APP_DEV_CDP_PORT` from the project's `.env`. For a stable port, use `pnpm --filter <app-package> dev -- --cdp-port <free-port>` where supported.
- Repository [launchers](../../../../scripts/lib/dev-app-launch.mjs) default to `pnpm dev:desktop` (9333), `dev:lab` (9335) and `dev:harness` (9337). `--cdp-port` takes precedence and `--no-cdp` disables CDP. For independent Apps such as Zhiyu and Utopia, use the matching checkout's supervised entry and the loopback CDP target it reports.
- Use CDP for renderer controls and Computer Use for native windows, system dialogs and behavior CDP cannot cover.
- Preserve native sizing. Resize the window through its owner UI for responsive checks. Avoid fixed Playwright viewports and `Emulation.setDeviceMetricsOverride` in ordinary acceptance. If emulation is required, call `Emulation.clearDeviceMetricsOverride` in `finally` before disconnecting, restore other test overrides and verify that the renderer fills the native content area.

## Check the affected shell

- For `managed-web`, verify host injection of `#nimi-shell-bootstrap` and `/__nimi/shell/.../shell.js` without bundling `@nimiplatform/app-shell/runtime`. Verify the Nimi Center edge handle or the App’s alternate entry, connection details and any declared `<nimi-model-pill slot-id="...">` in Shadow DOM. Check that the App does not duplicate connection status in its chrome.
- For `native` Apps, verify the App-owned Electron main process calls `configureNimiElectronAppHostProfile(app)` first and the renderer registers `@nimiplatform/app-shell/runtime`.

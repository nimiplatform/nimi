---
name: nimi-app-acceptance
description: Verify real Nimi Home or App interactions on the requested desktop, Web, or Android surface and debug the matching renderer.
---

# Nimi Home and App acceptance

Verify the requested behavior in the real supported Home or App. Start from the affected consumer and its direct contract; use the applicable `AGENTS.md` chain and the target's `package.json` + `nimi.app.yaml` (`schema_version: 2`) to choose the existing launch command.

## Home and desktop Apps (`managed-web` and `native`)

- Launch Home through its guarded Desktop package script and desktop Apps through their guarded scripts with Desktop-supervised Electron (`nimi-app dev`). Attach to the exact product being tested: Home's CDP is valid for Home acceptance, but cannot substitute for an App's own renderer and permissions. Do not open a direct Vite renderer or use another product's target as a substitute.
- For `managed-web` Apps, verify that the host injects `#nimi-shell-bootstrap` and `/__nimi/shell/.../shell.js` (no bundled `@nimiplatform/app-shell/runtime`), and that `<nimi-shell>`, `<nimi-status-pill>`, and `<nimi-model-pill slot-id="...">` operate cleanly inside Shadow DOM. For `native` Electron Apps, verify the App-owned Electron main process calls `configureNimiElectronAppHostProfile(app)` first and the renderer registers `@nimiplatform/app-shell/runtime`.
- Generic `nimi-app dev` selects and prints an ephemeral loopback CDP port. When a stable port is needed, use `pnpm --filter <app-package> dev -- --cdp-port <free-port>` with the actual package and an available port.
- Root `pnpm dev:desktop` (9333), `dev:zhiyu` (9334), `dev:lab` (9335), `dev:avatar` (9336), and `dev:harness` (9337) own deterministic default ports. Generic dev may read the exact `NIMI_APP_DEV_CDP_PORT` override from the project `.env`; `--cdp-port` overrides either path and `--no-cdp` disables CDP.
- Keep CDP loopback-only, development-only, and ephemeral. Prefer the matching CDP target for Home and App web UI, including Home's trusted management pages. Use Computer Use for native windows, system dialogs, and behavior CDP cannot cover; being an owner UI alone is not a reason to exclude CDP.
- To resume existing development data, use the exact registration selected from Desktop's current registration list. After Desktop restarts, refresh that list to obtain its new selector; an expired selector does not mean the registration is gone. A plain `dev` launch requires an explicit selection when registrations already exist; non-interactive runs must pass `--resume`. Use `--new-registration` only when the task calls for separate App data. Never replace a rejected resume with new registration.

## Web Apps (`web` / Hosted Web / `pc-app-tunnel`)

- Use the declared Web entry (`nimi-app dev --platform web` when supported). For same-machine development, use a signed-in Home with Developer Mode enabled, confirm the project in Home and open the exact printed HTTP origin (`web-local-dev.mjs` serves the inline branded SSR authorize page; unmatched `/api/*` fails closed with `404`). For Realm-backed development, pass `--realm official` or `--realm local` and use the environment's admitted HTTPS origin, official Runtime-client login and PC Home confirmation.
- For `pc-app-tunnel` Apps (`remote_access.mode: pc-app-tunnel`), verify single-track blocking `shell-preload.js` injection (zero Service Worker `/__nimi/tunnel-sw.js` — locked `1A`), explicit Tier-2 PC Home approval bound to `target_registration_handle`, `remote_access.routes` allowlist enforcement, zero-rewrite relative `/api/*` requests over DC2, and `/account/runtime` remote pause/resume (`2A`).
- Operate the browser UI with DOM/CDP and reuse existing source approval; never inject a native bridge or treat local startup/build as successful AI consumption. Native registration selectors, installers and native launch checks do not apply to the Web carrier.

## Android Apps (`mobile`)

- Use the target App's documented mobile entry (`nimi-app dev --platform mobile` or Android Gradle build) with `@nimiplatform/app-shell/mobile` (`NimiAppAccessPlugin.java`) and exercise the requested action on the Android device. For official Realm testing, verify the system browser returns to the App through the registered HTTPS App Link. The private-use scheme applies only to explicitly selected local Realm development. Follow the [Zhiyu Android guide](../../../apps/zhiyu/README.md#android-普通开发与本地联调).

## Observe and complete

- Reproduce the reported behavior or exercise the newly requested interaction, repair failures within scope, and rerun the affected journey. A missing prerequisite blocks only dependent work.
- Verify AI slot seeding from Account Default, machine-local single-active slot switching via `<nimi-model-pill slot-id="...">`, and `local_only: true` route enforcement when relevant. For local server Apps using Kit's in-process loopback OpenAI bridge, confirm single-user mode (`3A`) and verify the bridge Nonce is never leaked to MCP stdio child processes.
- Use existing browser/CDP tooling for renderer controls and the target device for Android system interactions. Do not invoke private bridge or service interfaces, inject success, or bypass registration, authorization, or permission checks to replace the user journey. Do not add alternative CDP defaults, acceptance harnesses, Playwright projects, helper endpoints, recordings, fixtures, baselines, or evidence systems.
- Preserve native window sizing during ordinary Electron acceptance: do not set a fixed Playwright viewport or call `Emulation.setDeviceMetricsOverride`. Exercise responsive layouts by resizing the native window through its owner UI. If a specific test requires device emulation, clear the override with `Emulation.clearDeviceMetricsOverride` in `finally` before disconnecting, restore any other overrides introduced by the test, and verify that the renderer fills the native content area before handoff.
- Run checks that cover the changed behavior (`nimi-app check` for manifest v2, AST, and dependency freshness). CDP visibility, screenshots, and fixture output do not establish the full product result.
- Report the observed outcome and mark relevant unexecuted paths `NOT-VERIFIED`. Put any necessary local artifacts under `.nimi/local/**`.

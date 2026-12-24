---
name: nimi-app-acceptance
description: Launch Nimi Home or Apps, verify real interactions or debug the matching desktop, Web or Android renderer.
---

# Nimi Home and App acceptance

Identify the requested user action, product, platform and observable result. Use the target's `AGENTS.md` chain, `package.json` and, for Apps, `nimi.app.yaml` (v2) to select its existing supported entry. Follow only the routes under test.

- [Home and Electron Apps](references/desktop.md) covers Desktop, `managed-web` and `native`, including registration reuse, CDP targets, native sizing and shell integration.
- For [Nimi Home Web](../../../apps/web/README.md), use the trusted account route. Public portal checks require [the composed site](../../../apps/web/DEPLOYMENT.md#composing--previewing-locally).
- [Web Apps](references/web.md) covers `web`, Hosted Web and `pc-app-tunnel`, including origin selection and PC Home approval.
- **Android** (`mobile`) uses the documented mobile entry (`nimi-app dev --platform mobile` or Android Gradle build) with `@nimiplatform/app-shell/mobile` and `NimiAppAccessPlugin.java`. Exercise the action on the device. For official Realm, verify the system browser returns through the registered HTTPS App Link. The private-use scheme is only for explicitly selected local Realm development. See the [Android integration guide](https://docs.nimi.ai/start/connect-android-app).

## Verify the result

- Use the product's actual UI and permissions. Never substitute private bridge or service calls, injected success, or a registration, authorization or permission bypass. Reproduce the failure or exercise the new behavior. When repairs are authorized, rerun the affected journey after the fix.
- For affected AI settings, check Account Default seeding, one active machine-local selection per slot in Nimi Center, any declared `<nimi-model-pill slot-id="...">` shortcuts and enforcement of `local_only: true` where declared. For local server Apps using Kit's in-process loopback OpenAI bridge, confirm single-user mode and that the bridge Nonce never reaches MCP stdio children.
- In standalone App Tools projects, run `pnpm exec nimi-app check` for manifest v2, AST and dependency freshness. In this checkout, use the [workspace checks](../../../TESTING.md#1-component-verification-matrix) for Home, Harness and Lab. Use existing tools. Do not add harnesses, Playwright projects, helper endpoints, recordings, fixtures, baselines or evidence systems.
- Report the observed user outcome. Startup, CDP visibility, screenshots and fixtures alone cannot establish end-to-end success. Mark relevant unrun paths `NOT-VERIFIED`, explain the gap and continue independent checks. Keep necessary local artifacts under `.nimi/local/**`.

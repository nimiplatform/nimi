---
name: nimi-app-lifecycle
description: Assess Nimi App integration or create, adapt, upgrade, verify and release an App. Use for development, not the App's own creative or research work.
---

# Nimi App development

Start with the requested user outcome, the App's own instructions and its actual entry point. Check the relevant scripts in `package.json` and the selected carriers in `nimi.app.yaml` when present. A feasibility review or plan can start before either file exists.

## Choose the current task

Read only the applicable guide. For an audit or plan, deliver evidence and a proposal. When implementation is also authorized, continue without asking for the same approval. On resumption, retain user decisions and recheck assumptions affected by new evidence.

| Task | Guide |
| --- | --- |
| Decide whether to integrate, estimate effort or compare capability fit | [Audit](references/audit.md) |
| Start a new project | [Create](references/create.md) |
| Integrate an existing App or change carriers, model slots, shell, tunnel or loopback bridge | [Adapt](references/adapt.md) |
| Investigate a missing capability or a broken public call | [Platform gaps](references/platform-gaps.md) |
| Refresh managed guidance, migrate a manifest or change dependencies and local packages | [Platform upgrade](references/upgrade-platform.md) |
| Bring changes from an upstream project into a fork | [Upstream sync](references/sync-upstream.md) |
| Write the App introduction shown in Home | [Introduction](references/introduction.md) |
| Declare audience, content, AI output and data handling | [Safety declaration](references/safety-declaration.md) |
| Verify a user journey, install or update | [Acceptance](references/acceptance.md) |
| Prepare a GitHub Release or Registry submission | [Release](references/release.md) |
| Prepare storefront artwork and localized presentation | [Storefront](references/storefront.md) |

## Keep the App in control

- `nimi.app.yaml` v2 declares intent. `package.json` supplies the version. Use Node, pnpm and the App's declared packages. Keep its Host, business accounts, tools, non-AI services, UI, sources and licenses. Preserve the original Tauri toolchain unless migration to Electron is authorized.
- **Non-intrusive UI & strict ownership**: Use the public SDK and App Shell (`<nimi-shell>` mounted as an empty sibling, never wrapping the App root). Nimi Center owns account, PC connection status, transient disconnect recovery and model selection; do not inject persistent Nimi status bars, connection badges or optional-slot nags into App headers, sidebars or onboarding. Gate Nimi actions on demand with `requireNimiRuntime()` and mount `<nimi-model-pill>` only in Settings or existing upstream model-picker locations.
- **App-owned product & draft semantics**: Unauthenticated behavior (read-only, ephemeral edits, browser-local drafts, or own backend), storage choice (AI-only, Runtime JSON documents or `storage.assets`) and any sync/import UX are strictly App-level decisions. Nimi supplies decoupled mechanisms (`access_mode`, `requireNimiRuntime()`, `nimi:scope-change` `retained`/`reason`, Runtime storage); do not invent defensive Nimi UI or assume one universal draft policy.
- Runtime enforces AI routing and local-only constraints. Keep product edits direct and preserve supported cases. Add recovery or compatibility logic only for concrete failures or an explicit contract.
- Before initialization, `nimi-app --help` locates this packaged guide. Dependency installation does not activate it. Explicit `init` or `sync` maintains the project copy and the marked App Tools block in `AGENTS.md`. Keep App-specific instructions outside both.

Run checks for the affected behavior and reuse applicable evidence. Separate command results from observed user outcomes. Explain any relevant `NOT-VERIFIED` gaps. Reinitialization and release work require a corresponding task or changed input.

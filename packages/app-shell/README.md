# `@nimiplatform/app-shell`

Nimi Center is the shared Shadow DOM account, PC connection, model and partner control surface for Nimi Apps across Hosted Web, Desktop (`managed-web` & `native`), and Android Capacitor.

## Subpaths (Strict 3-Subpath Contract)

- `@nimiplatform/app-shell` — Runtime-free (<2 KB) accessor (`getNimiShell()`, `waitForNimiShell()`) and TypeScript/DOM/JSX contracts only. Never bundles Shadow DOM runtime or calls `customElements.define`.
- `@nimiplatform/app-shell/runtime` — Full Shadow DOM Custom Elements (`<nimi-shell>`, `<nimi-status-pill>`, `<nimi-model-pill slot-id="...">`), headless session, Electron renderer bridge, and version-matched browser assets (`dist/browser/{shell.js,shell-preload.js,agent-center.js,manifest.json}`). The core loads the self-contained Kit and React asset only on entry to full partner management.
- `@nimiplatform/app-shell/mobile` — Android 12+ Capacitor session adapter (`createMobileNimiAppSession`) and native `NimiAppAccess` Android plugin (`android/`).

## Custom Elements

- `<nimi-shell>` — Singleton Shadow DOM orchestrator and portal root hosting the single-row Nimi Center (`Overview` for multi-domain or multi-slot Apps, direct `AI Models` / `Partners` / `Connection & access` for single-domain Apps), header connection popover, and footer identity + truthful Access Scope popover.
- `<nimi-status-pill variant="pill|compact|icon">` opens the account and connection section in Nimi Center.
- `<nimi-model-pill slot-id="<id>">` — Displays the active model, its source (`Local` / `Local Service` / `Cloud`), and the verification state for Local and Local Service models. Click to open the slot in Nimi Center. Cloud choices show whether a model was found on refresh or entered manually. Always uses `slot-id` (never HTML `slot`).

## Opening Nimi Center

The edge handle is available by default. Use `hide-handle` only with a persistent alternative entry. `hide-models` and `hide-agents` may omit optional sections. The current connection supplies display availability. Every operation is authorized independently by Runtime.

```ts
const shell = await waitForNimiShell();
shell.openCenter({ section: 'models', slotId: 'main' });
shell.closeCenter();
```

Use `openCenter()` for the default view (`overview` when aggregating AI Models + Partners or 2+ AI slots; direct `models`, `agents`, or `account` for single-domain Apps) or select `overview`, `models`, `agents`, or `account`. A current-session `agentHandle` may accompany `agents`. The model drawer and status menu methods have been removed. Update their callers when upgrading the SDK, App Shell and Host together.

## Runtime Declared Slots & Shared Records

Apps declare static `ai_slots` in `nimi.app.yaml`. When an App needs localized slot labels/descriptions or projects multiple capability entries onto a single Runtime AIConfig record, it may pass runtime `NimiDeclaredAiSlot[]` entries to `shell.setDeclaredSlots(slots)`:

- `recordSlotId` (optional): Runtime AIConfig record `slot_id` backing the entry (for example `'main'` when multiple capability entries share one record). Defaults to `slotId`.
- Changing an existing `slotId`'s `allowedRoutes`, `localOnly`, `capabilityContract`, `recordSlotId`, or `requiredFeatures` invalidates cached candidates and rebuilds the open slot panel so stale routes or candidates cannot be submitted.
- Runtime slot declaration is strictly UI presentation and projection. It never widens, lowers, or overrides Runtime's manifest-enforced `LOCAL_ONLY` floor, `AppAccess`, or capability authorization boundaries.

## Host CSS Custom Properties

- `--nimi-shell-tone`: `light | dark | auto`
- `--nimi-shell-accent`: `<color>` (default `#1476D4`; foreground text is computed dynamically to guarantee WCAG AA >= 4.5:1 contrast)
- `--nimi-shell-radius`: `<length>` (default `12px`)
- `--nimi-shell-z-index`: `<integer>` (default `2147483000`)

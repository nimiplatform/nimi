# @nimiplatform/app-shell

Add a model picker, sign-in and connection controls to an existing app without rebuilding its interface. Nimi Center opens from the edge of your window. You can also put a model button next to the feature that uses it.

For example, a notes editor can display a model choice for **Summarize**. The user chooses a model there, while your editor decides what gets sent and whether to save the result. See [Hello Nimi Notes](https://github.com/nimiplatform/nimi/tree/main/examples/apps/hello-nimi-app).

## Installation

```bash
pnpm add @nimiplatform/app-shell @nimiplatform/sdk
```

When targeting Android via `@nimiplatform/app-shell/mobile`, install the optional Capacitor peer dependencies (`@capacitor/core@^8`, `@capacitor/app@^8`, `@capacitor/browser@^8`).

## Choose the entry point for your host

A `managed-web` or `web` app built with App Tools imports the root package. The host or Vite plugin supplies the browser runtime. Register the custom elements yourself only in a native Electron renderer or an independent self-hosted site outside that toolchain.

- `@nimiplatform/app-shell` — Runtime-free (<2 KB) accessor (`getNimiShell()`, `waitForNimiShell()`) and TypeScript/DOM/JSX contracts only. Never bundles Shadow DOM runtime or calls `customElements.define`.
- `@nimiplatform/app-shell/runtime` — Full Shadow DOM Custom Elements (`<nimi-shell>`, `<nimi-model-pill slot-id="...">`), headless session, Electron renderer bridge, and version-matched browser assets (`dist/browser/{shell.js,shell-preload.js,agent-center.js,manifest.json}`). The self-contained Kit and React partner manager loads lazily only when the user enters full partner management.
- `@nimiplatform/app-shell/mobile` — Android 12+ Capacitor session adapter (`createMobileNimiAppSession`) and native `NimiAppAccess` Android plugin (`android/`).

## Custom Elements

- `<nimi-shell>` — Mount once in the document body to host Nimi Center, connection status, account identity and access details.
- `<nimi-model-pill slot-id="<id>">` — Displays the active model, its source (`Local` / `Local Service` / `Cloud`), and the verification state for Local and Local Service models. Clicking opens the slot in Nimi Center. Cloud choices show whether a model was discovered on refresh or entered manually. Always uses `slot-id` (never HTML `slot`).

## Opening Nimi Center

The edge handle shows connection status by default. Hover for details or activate it to open Nimi Center. Remove the retired `<nimi-status-pill>` and its `NimiStatusPill*` types from existing Apps. Keep connection details in Nimi Center and show recovery instructions when a task is interrupted.

If your App handles partner navigation in place, set `handle-section="account"` on `<nimi-shell>` to open Connection & access from the edge. The Local agents action still opens the in-place panel, and `openCenter()` keeps its usual destination.

Use `hide-handle` only when providing a persistent alternative entry. `hide-models` and `hide-agents` omit optional sections. Display availability reflects the current connection. Runtime authorizes every operation independently.

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

const shell = await waitForNimiShell();
// Open Nimi Center on demand (for example, from a Settings button or unset-slot prompt):
shell.openCenter({ section: 'models', slotId: 'main' });
```

Close Nimi Center separately when needed (for example, after an App route change or shortcut):

```ts
shell.closeCenter();
```

Call `openCenter()` for the default view (`overview` when combining AI Models + Partners or 2+ AI slots; direct `models`, `agents`, or `account` for single-domain Apps), or pass an explicit `section` (`overview`, `models`, `agents`, or `account`). An optional current-session `agentHandle` can be passed with `section: 'agents'`.

## Runtime Declared Slots & Shared Records

Apps declare static `ai_slots` in `nimi.app.yaml`. When an App needs localized slot labels/descriptions or projects multiple capability entries onto a single Runtime AIConfig record, pass runtime `NimiDeclaredAiSlot[]` entries to `shell.setDeclaredSlots(slots)`:

- `recordSlotId` (optional): Runtime AIConfig record `slot_id` backing the entry (for example `'main'` when multiple capability entries share one record). Defaults to `slotId`.
- Changing an existing `slotId`'s `allowedRoutes`, `localOnly`, `capabilityContract`, `recordSlotId`, or `requiredFeatures` invalidates cached candidates and rebuilds the open slot panel so stale routes or candidates cannot be submitted.
- Runtime slot declaration is strictly UI presentation and projection. It never widens, lowers, or overrides Runtime's manifest-enforced `LOCAL_ONLY` floor, `AppAccess`, or capability authorization boundaries.

## Host CSS Custom Properties

- `--nimi-shell-tone`: `light | dark | auto`
- `--nimi-shell-accent`: `<color>` (default `#1476D4`; foreground text is computed dynamically to guarantee WCAG AA >= 4.5:1 contrast)
- `--nimi-shell-radius`: `<length>` (default `12px`)
- `--nimi-shell-z-index`: `<integer>` (default `2147483000`)

## Development & Verification

From the repository root:

```bash
pnpm --filter @nimiplatform/app-shell generate:commands
pnpm --filter @nimiplatform/app-shell build
pnpm --filter @nimiplatform/app-shell typecheck
pnpm --filter @nimiplatform/app-shell lint
pnpm --filter @nimiplatform/app-shell test
```

## Documentation & License

- Platform docs: [https://docs.nimi.ai](https://docs.nimi.ai)
- Repository: [https://github.com/nimiplatform/nimi/tree/main/packages/app-shell](https://github.com/nimiplatform/nimi/tree/main/packages/app-shell)
- License: [MIT](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/LICENSE)

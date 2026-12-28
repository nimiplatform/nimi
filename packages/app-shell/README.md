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

- `@nimiplatform/app-shell` — Accessors (`getNimiShell()`, `waitForNimiShell()`, `requireNimiRuntime()`, `isNimiConnectionRequiredResult()`, `isNimiSlotReady()`, `NIMI_CONNECTION_REQUIRED_REASON_CODE`), TypeScript/DOM/JSX contracts and the headless `createNimiAppSession()` and `createWebNimiAppSession()` factories. The root entry stays under 2 KiB and registers no elements. The Web factory loads the remote transport on connection. Its `inline` option is for a Realm-reviewed first-party Web source using the current browser login.
- `@nimiplatform/app-shell/runtime` — Full Shadow DOM Custom Elements (`<nimi-shell>`, `<nimi-model-pill slot-id="...">`), headless session, Electron renderer bridge, and version-matched browser assets (`dist/browser/{shell.js,shell-preload.js,agent-center.js,manifest.json}`). The self-contained Kit and React partner manager loads lazily only when the user enters full partner management.
- `@nimiplatform/app-shell/mobile` — Android 12+ Capacitor session adapter (`createMobileNimiAppSession`) and native `NimiAppAccess` Android plugin (`android/`).

## Upgrading from 0.27 to 0.28

For Desktop Managed Web and Hosted Web, deploy the host's versioned Shell assets before an App starts reading the new snapshot fields. Existing 0.27 Apps that only use the root accessors and `webView` can keep using them. An open page keeps its loaded Shell until it reloads. Roll back Apps that require the new fields before rolling back the host.

For native Electron, mobile and self-hosted sites, build and roll back the Shell and its session provider together. If you call `attachSession()` with your own provider, every snapshot must include both fields below, including the initial and signed-out snapshots. A 0.27 provider can leave the 0.28 Shell unable to expose the connected scope or lock the workspace after access is revoked.

- `revoked` is a boolean. Keep it true after access is revoked and while `pendingRevocation` is true. Clear private working state and block new work until access is restored or sign-out is confirmed.
- `view` is the current `NimiAppView`, or `null` when there is no admitted view. Keep the same scope across ordinary refreshes. On a retained Web disconnect, abort the old scope, keep the view key and set `view.scope` to `null`. Reconnect with a fresh scope. Set `view` to `null` on sign-out or revocation.

The [Remote Writing Desk example](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web) shows how a website with its own accounts publishes these snapshots.

## Custom Elements

- `<nimi-shell>` — Mount once as an **empty sibling** of your App root (it uses Shadow DOM with no `<slot>`, so never wrap the App root inside `<nimi-shell>`). Hosts Nimi Center, connection status, built-in transient disconnect `.recovery-bar`, account identity, and access gating (`access_mode: auth-required | guest-preview`).
- `<nimi-model-pill slot-id="<id>">` — Displays the selected model, its source (`Local` / `External service` / `Cloud`), and verification for local models and external services. An external service can run on this PC, on another device or in the cloud. The badge describes the selection and does not indicate a request has run. Clicking opens the slot in Nimi Center or shows connection guidance. Cloud choices distinguish discovered and manually entered models. Use `slot-id` in Settings or an existing model picker.

The sign-in card and Nimi Center use the App name from `nimi.app.yaml`.
Provide `locales.zh` for a Chinese name and summary. The Chinese card also
uses the matching storefront tagline and highlights when present. If the
App has no Chinese entry, it uses its English introduction.

## On-Demand Gating (`requireNimiRuntime`) & Non-Intrusive Ownership

Nimi Center owns sign-in, PC connection status, transient reconnect notices, and model selection. Keep persistent Nimi status bars, connection badges, and optional-slot nags out of your App's own headers, sidebars, and onboarding. Your App owns its product UI, unauthenticated behavior, draft lifecycle, and storage strategy.

For `direct` Apps that are useful before sign-in (`access_mode: guest-preview`), gate user-initiated Nimi actions on demand instead of blocking cold visits or rewriting button labels:

```ts
import {
  isNimiSlotReady,
  requireNimiRuntime,
  waitForNimiShell,
} from '@nimiplatform/app-shell';

// Passive checks stay silent (never auto-open Nimi Center on page load):
const shell = await waitForNimiShell();
export const mainSlotReady = () => isNimiSlotReady(shell.getSlotState('main'));

// Call this from the user's Summarize action. Nimi Center prompts if needed.
export async function summarize(text: string) {
  const gate = await requireNimiRuntime({
    feature: 'Summarize note',
    action: 'ai',
    slotId: 'main',
  });
  if (!gate.ok) return;

  const { scope } = gate;
  return scope.client.ai.scenario.execute({
    type: 'text-generate',
    messages: [{ role: 'user', text: `Summarize this note:\n${text}` }],
  }, { selection: { slotId: 'main' }, signal: scope.signal });
}
```

## Session Lifecycle Events (`NimiShellEvents`)

`<nimi-shell>` emits typed DOM events so your App can apply its own draft and cache policy cleanly:

- `nimi:scope-change` (`detail: { scope, viewKey, retained, reason }`):
  - `reason: 'connected'` — Live authorized `scope` ready.
  - `reason: 'transient-disconnect'` (`retained: true`, `scope: null`) — Temporary disconnect on the same verified view; keep workspace and unsent edits intact (`<nimi-shell>` displays `.recovery-bar`).
  - `reason: 'manual-disconnect'` (`retained: false`, `scope: null`) — User disconnected manually; stays disconnected until user reconnects.
  - `reason: 'signed-out' | 'revoked'` (`retained: false`, `scope: null`) — Clear in-memory/working private account caches.
  - `reason: 'session-changed'` — The old view was not retained. Discard its operation handles and wait for a new scope.
  - Cross-account switch reloads the document automatically.
- `nimi:disconnected` (`detail: { manual, retained }`) — Runtime connection ended.
- `nimi:revoked` (`detail: { reasonCode }`) — Access paused, revoked, or unexpectedly lost; sibling Light DOM is marked `inert` until resolved.
- `nimi:slot-change` (`detail: { slotId, slot }`) — Declared slot state updated (`slot.ready` reflects configured readiness).
- `nimi:state-change` (`detail: { snapshot }`) — Full `NimiAppSessionSnapshot` update.

## Opening Nimi Center

The edge handle shows connection status by default. Hover for details or activate it to open Nimi Center. Remove the retired `<nimi-status-pill>` and its `NimiStatusPill*` types from existing Apps. Keep connection details in Nimi Center and show recovery instructions when a task is interrupted.

If your App handles partner navigation in place, set `handle-section="account"` on `<nimi-shell>` to open Connection & access from the edge. The Local agents action still opens the in-place panel, and `openCenter()` keeps its usual destination.

Use `hide-handle` only when providing a persistent alternative entry. `hide-models` and `hide-agents` omit optional sections. Display availability reflects the current connection. Runtime authorizes every operation independently.

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

const shell = await waitForNimiShell();
// Connect these handlers to your Settings button and route changes.
export function chooseModel() {
  shell.openCenter({ section: 'models', slotId: 'main' });
}

export function closeSettings() {
  shell.closeCenter();
}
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

<!-- nimi-docs: {"authority":["rule.nimi.platform.ui-design-system.remote-app-session","rule.nimi.platform.app-ecosystem.p-scaf-016b"],"sources":["packages/app-shell/src/core/types.ts","packages/app-shell/README.md","app-tools/lib/app-ast-checks.mjs","sdks/typescript/core/ai/config-selection.ts"]} -->

# Let users choose a model in your app

Put a model picker next to **Summarize** in an editor. Users can open **Nimi Center**, choose a model and return to the same draft. Nimi Center also handles Nimi sign-in, PC connection status, partners and tunnel status. App Shell works with your existing UI framework.

## Choose the right import

For `managed-web` or `web`, import `waitForNimiShell()` from `@nimiplatform/app-shell`. Use the table to see which entry points apply to your environment.

| Subpath | Size / Side Effects | Allowed Carriers |
| --- | --- | --- |
| `@nimiplatform/app-shell` | `<2 KB`, zero side effects; exports `getNimiShell()`, `waitForNimiShell()`, and TypeScript/DOM/JSX contracts only | **All carriers** (`managed-web`, `native`, `web`, `mobile`) |
| `@nimiplatform/app-shell/runtime` | Registers `<nimi-shell>` and `<nimi-model-pill>`, provides the headless session and Electron bridge | **`native` Electron renderers** (and standalone self-hosted external websites outside `nimi-app`) |
| `@nimiplatform/app-shell/mobile` | Android 12+ Capacitor session (`createMobileNimiAppSession`) and `NimiAppAccess` Android plugin | **`mobile` Android Capacitor Apps only** |

For `managed-web` and `web`, `nimiAppVitePlugin()` supplies the scripts during development. The desktop host or Hosted Web supplies `shell.js`, the optional `shell-preload.js` for tunnels and the on-demand `agent-center.js` in releases. Importing `/runtime` or `/mobile` in these projects causes `nimi-app check` to reject the source or browser bundle.

## Mount the shell and optional shortcuts

Mount `<nimi-shell>` once in your document body. Its edge handle shows connection status and opens Nimi Center. Keep the App header free of duplicate status labels. If a connection loss interrupts a task, tell the user how to resume it.

If your App opens partner controls in place, set `handle-section="account"` on `<nimi-shell>` to open **Connection & access** from the edge handle. This leaves the default destination of `shell.openCenter()` unchanged.

| Element | Purpose | Key Attributes |
| --- | --- | --- |
| `<nimi-shell>` | Singleton Shadow DOM host for Nimi Center (`Overview`, `AI Models`, `Local agents`, `Connection & access`) | `hide-handle` (use only if you render a persistent alternative entry), `hide-models`, `hide-agents` |
| `<nimi-model-pill>` | Shows active model, source (`Local` / `Local Service` / `Cloud`), and verification state for Local / Local Service models; clicks open that slot in Nimi Center | `slot-id="<id>"` — **always `slot-id`**, never standard HTML `slot` |

```html
<nimi-shell></nimi-shell>
<header>
  <nimi-model-pill slot-id="main"></nimi-model-pill>
</header>
```

## Accessing `shell.scope` and controlling Nimi Center

After `waitForNimiShell()` resolves, check `shell.scope` again at the time of the action. It remains `null` until sign-in and the Runtime connection are both ready.

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

export async function runHelloTurn() {
  const shell = await waitForNimiShell();

  // Portable Runtime client + feature availability + abort signal for this session.
  const scope = shell.scope;
  if (!scope) {
    shell.openCenter({ section: 'account' });
    return null;
  }

  // Verify the target slot is configured before invoking Runtime.
  const slot = shell.getSlotState('main');
  if (
    !slot
    || slot.source === 'unset'
    || !['local-configured', 'cloud-configured', 'external-configured'].includes(slot.posture)
  ) {
    shell.openCenter({ section: 'models', slotId: 'main' });
    return null;
  }

  return scope.client.ai.scenario.execute(
    {
      type: 'text-generate',
      messages: [{ role: 'user', text: 'Hello from Nimi App' }],
    },
    { selection: { slotId: 'main' }, signal: scope.signal },
  );
}
```

### `NimiAppScope` fields

When `shell.snapshot.runtime.status === 'connected'`, `shell.scope` is non-null and exposes:

- `client`: `NimiAppRuntimeClient` — portable across `managed-web`, `native`, `web`, and `mobile` (intentionally omits native-only `auth`, `currentUser`, and `host`).
- `features`: `NimiAppFeatureAvailability` — UI availability hints for the active connection (Runtime still authorizes every call independently).
- `signal`: `AbortSignal` — aborts automatically when the session ends, disconnects beyond retention, or is revoked.
- `viewKey`: `string` — changes whenever the active account or session binding rotates; use it as a React key or reset token so stale views never leak across accounts.

### Opening and closing Nimi Center

```ts
// Default view (Overview for multi-domain / multi-slot Apps, direct tab for single-domain Apps)
shell.openCenter();

// Jump straight to a specific slot, partner, or account/connection panel
shell.openCenter({ section: 'models', slotId: 'main' });
shell.openCenter({ section: 'agents', agentHandle });
shell.openCenter({ section: 'account' });

shell.closeCenter();
```

### Slot inspection and helper methods

- `shell.getSlotState(slotId)` / `shell.listSlotStates()` — Returns `NimiShellSlotState` (`slotId`, `capabilityContract`, `label`, `modelName`, `source`, `verificationState`, `posture`, `localOnly`, `voiceId`, `voiceName`). Check `posture` against SDK `ModelConfigCapabilityPosture` values (`'local-configured' | 'cloud-configured' | 'external-configured'`), not `'ready'`—`posture` reports **configuration state**, whereas actual model readiness is enforced at execution time. For external services (such as Ollama or ComfyUI), distinguish the three related values: `allowedRoutes: ['external']` (permitted route array in slot declarations), `source: 'local-service'` (shown as the `Local Service` badge on `<nimi-model-pill>`), and `posture: 'external-configured'`.
- `shell.refreshSlots()` — Re-reads slot states from Runtime.
- `shell.seedSlotsFromAccountDefault()` — Seeds unset slots from the user's Account Default configuration without overwriting already-configured slots.
- `shell.tunnelStatus` — Current `NimiShellTunnelStatus` (`ready`, `app-not-running`, `waking`, `wake-failed`, `unavailable`) for `pc-app-tunnel` Apps.

## Runtime-declared slots (`setDeclaredSlots`)

Static `ai_slots` in `nimi.app.yaml` define your App's baseline slots and policy floor. When your UI needs localized slot labels/descriptions or maps multiple capability entries onto a single Runtime AIConfig record (as Nimi Lab does with `recordSlotId: 'main'`), call `shell.setDeclaredSlots(slots)`:

```ts
shell.setDeclaredSlots([
  {
    slotId: 'text.generate',
    recordSlotId: 'main',
    capabilityContract: 'text.generate',
    label: t('slots.textGenerate'),
    description: t('slots.textGenerateDesc'),
    required: true,
  },
  {
    slotId: 'image.upscale',
    recordSlotId: 'main',
    capabilityContract: 'image.upscale',
    label: t('slots.imageUpscale'),
    localOnly: true,
  },
]);
```

Changing an existing slot's `allowedRoutes`, `localOnly`, `capabilityContract`, `recordSlotId`, or `requiredFeatures` invalidates cached candidates and rebuilds the open slot panel immediately. Runtime slot declarations affect presentation only—they can never loosen a manifest-enforced `local_only` floor or expand `app_access`.

## Events and revocation handling

Listen on the `<nimi-shell>` element for typed lifecycle events:

| Event | Detail | When to Handle |
| --- | --- | --- |
| `nimi:ready` | `{ shell, snapshot }` | Shell element initialized |
| `nimi:scope-change` | `{ scope, viewKey }` | Runtime scope bound, rotated, or cleared; reload account-scoped state |
| `nimi:state-change` | `{ snapshot }` | Identity, connection stage (`gathering`, `waiting-for-pc`, `awaiting-pc-approval`, `connecting`, `connected`, `closed`), or issue changed |
| `nimi:slot-change` | `{ slotId, slot }` | Active model, voice, or posture changed for a slot |
| `nimi:disconnected` | `{ manual, retained }` | Connection closed; `retained: true` means the UI may keep visible drafts during disconnect grace |
| `nimi:revoked` | `{ reasonCode? }` | Access revoked or signed out—**immediately abort in-flight work and clear sensitive drafts and cached records** |
| `nimi:open-agent-center` | `{ agentHandle? }` | Optional interception for hosts embedding an in-place Kit partner panel |

```ts
shell.addEventListener('nimi:revoked', (event) => {
  activeAbortController?.abort();
  clearSensitiveDraftsAndLists();
  console.info('Access revoked:', event.detail.reasonCode);
});
```

## Styling with host CSS custom properties

Because Nimi Center renders inside a Shadow DOM, your App's CSS will not break shell internals. Customize the shell's appearance through four host CSS custom properties:

```css
:root {
  --nimi-shell-tone: auto;        /* light | dark | auto */
  --nimi-shell-accent: #1476D4;   /* default #1476D4; foreground contrast computed >= 4.5:1 WCAG AA */
  --nimi-shell-radius: 12px;      /* default 12px */
  --nimi-shell-z-index: 2147483000;
}
```

Keep `surface_tone` in `nimi.app.yaml` consistent with `--nimi-shell-tone`.

## Source Basis

- [`packages/app-shell/src/core/types.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/types.ts)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
- [`app-tools/lib/app-ast-checks.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-ast-checks.mjs)
- [`sdks/typescript/core/ai/config-selection.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/config-selection.ts)
- [`.nimi/spec/platform/ui-design-system.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/ui-design-system.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)

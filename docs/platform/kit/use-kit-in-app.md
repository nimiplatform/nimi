<!-- nimi-docs: {"authority":["rule.nimi.platform.ui-design-system.remote-app-session","rule.nimi.platform.ui-design-system.android-app-session"],"sources":["kit/package.json","packages/app-shell/src/core/app-session.ts","packages/app-shell/src/core/web.ts","packages/app-shell/src/mobile.ts","packages/app-shell/android"]} -->

# Use Kit in an App

Use `@nimiplatform/kit` when an application needs shared Nimi UI components, authentication surfaces, Shell host integration glue, telemetry, AI capability configuration, or reusable feature surfaces.

Application code should import Kit exclusively through public subpaths declared in `kit/package.json`; never import internal source modules directly (e.g. `kit/**/src`), and avoid re-implementing capabilities that Kit already provides.

## Installation and Dependencies

Native App scaffolds include Kit for their Electron host. To add Kit to an existing project alongside the SDK, use matching package versions.

[Select published artifacts or complete source archives](/start/install), keeping that delivery mode and your lockfile consistent.

Kit is built atop React 19. `react-dom`, `react-i18next`, and `electron` are peer dependencies used on demand by specific subpaths.

## Public Import Subpaths

| Requirement | Import Path |
| --- | --- |
| Shared UI primitives, themes, accessibility, motion | `@nimiplatform/kit/ui`, `@nimiplatform/kit/ui/a11y`, `@nimiplatform/kit/ui/motion`, and designated theme CSS files |
| Runtime account login and auth UI | `@nimiplatform/kit/auth` |
| Pure logic and capability utilities | Specific `@nimiplatform/kit/core/...` subpaths |
| Standard shell renderer bridge & bootstrap | `@nimiplatform/kit/shell/renderer/bridge`, `@nimiplatform/kit/shell/renderer/bootstrap` |
| Electron host process bridge | `@nimiplatform/kit/shell/electron/main`, `@nimiplatform/kit/shell/electron/preload` |
| Telemetry and React error boundaries | `@nimiplatform/kit/telemetry`, `@nimiplatform/kit/telemetry/error-boundary` |
| Agent Center, chat, avatar, model config, media, and generation surfaces | Specific `@nimiplatform/kit/features/...` subpaths |

Kit does not expose wildcard exports; the authoritative list of public entry points is defined in `kit/package.json` under `exports`.

## UI Components and Themes

Import standard UI primitives in your React components:

```ts
import { Button, IconButton, Dialog, cn } from '@nimiplatform/kit/ui';
import { VISUALLY_HIDDEN_CLASS_NAME, VISUALLY_HIDDEN_STYLE } from '@nimiplatform/kit/ui/a11y';
import { usePrefersReducedMotion } from '@nimiplatform/kit/ui/motion';
```

Import theme stylesheets in your application entry point:

```css
@import '@nimiplatform/kit/ui/styles.css';
@import '@nimiplatform/kit/ui/themes/light.css';
@import '@nimiplatform/kit/ui/themes/nimi-accent.css';
```

Apply one foundational base theme (`light.css` or `dark.css`) and overlay your application's accent package as needed. Do not redefine Kit's global `--nimi-*` CSS variables in application stylesheets.

## Shell Integration and Authentication

In renderer code, use renderer-safe Shell exports:

```ts
import {
  createNimiLocalAppStandardShellSurface,
  installNimiShellRuntimeBridge,
} from '@nimiplatform/kit/shell/renderer/bridge';
import { createRendererEntryModuleLoader } from '@nimiplatform/kit/shell/renderer/bootstrap';
```

The renderer bootstrap calls `installNimiShellRuntimeBridge()` once. `createNimiLocalAppStandardShellSurface()` provides the standard Shell implementation for the host-bound SDK client created via `createNimiClient({ localApp: { standardShell } })`. Use that client in App business logic.

In Electron main and preload scripts, use dedicated exports:

```ts
import { createElectronRuntimeBridgeCommandNames } from '@nimiplatform/kit/shell/electron/main';
import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload';
```

Never import Electron host modules into renderer code, and never bypass the Shell bridge to invoke internal Runtime private APIs.

## AI Capability Configuration

Applications can render AI settings out of the box using standard model-config components:

```ts
import { ModelConfigAIConfigSurface } from '@nimiplatform/kit/features/model-config';
```

Read the configuration with `client.aiConfig.get()`, pass its values, revision and effective selections to the panel, and supply `client.aiConfig.listOptions(query)` and `client.aiConfig.overwrite(input)` as callbacks. Editing requires the revision and both callbacks; without them, the panel is read-only.

- **Local capabilities**: Saves route markers and adheres to the host machine's selected Loadout for that capability.
- **Cloud capabilities**: Allows selecting an authorized connector and target model, persisting exact `connectorRef` and `CloudModelTarget` (`target`) settings in AIConfig.
- **Clear boundaries**: These are persistent configuration preferences, not runtime execution overrides; Runtime validates and snapshots settings upon submission, while capability readiness and inference execution remain independent assessments. See [AI Config](/sdk/ai-config-surface).

Agent Center surfaces equivalent configuration controls via `AgentCenterAIConfigSection` from `@nimiplatform/kit/features/agent-center/ui`.

## Reuse and Integration Guidelines

- Check Kit before hand-coding local UI primitives, auth dialogs, shell adapters, AI configuration panels, or chat windows.
- Rely strictly on public subpaths. If a needed capability exists only inside `kit/**/src`, export it officially from Kit first.
- Keep application-specific layouts, copy, and product logic inside the application.
- Keep execution semantics within Runtime and SDK calls.

## Verification

In the monorepo root:

```bash
pnpm --filter @nimiplatform/kit build
pnpm --filter @nimiplatform/kit test
pnpm check:nimi-kit
```

In an independent application repository:

```bash
pnpm run check
pnpm run test
```

## Shared App Sessions for Desktop, Web and Android

App Shell provides the account and connection controls for ordinary Apps. Keep `<nimi-shell>` mounted and read its current scope through `waitForNimiShell()` from `@nimiplatform/app-shell`. Use `<nimi-status-pill>` for account and connection status and `<nimi-model-pill slot-id="main">` for the model in the declared `main` slot.

| Carrier | Entry |
| --- | --- |
| Native Electron | `@nimiplatform/app-shell/runtime` provides the renderer bridge and the Desktop session factory. |
| Managed Web and hosted Web | App Tools injects App Shell through `nimiAppVitePlugin()`. |
| Android 12+ with Capacitor | `@nimiplatform/app-shell/mobile` provides `createMobileNimiAppSession` and the package includes the `NimiAppAccess` plugin. |

An account can be signed in while its primary Runtime is unreachable. Capture the current scope's client and signal for each action. When the scope ends, stop observing that action and discard late results. To prepare each carrier, follow the [Web](/start/connect-web-app) or [Android](/start/connect-android-app) guide.

## Source Basis

- [`kit/README.md`](https://github.com/nimiplatform/nimi/blob/main/kit/README.md)
- [`kit/package.json`](https://github.com/nimiplatform/nimi/blob/main/kit/package.json)
- [`.nimi/spec/platform/ui-design-system.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/ui-design-system.authority.yaml)
- [`apps/lab/src/lab/lab-ai-config-store.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-ai-config-store.ts)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
- [`packages/app-shell/src/core/app-session.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/app-session.ts)
- [`packages/app-shell/src/core/web.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/web.ts)
- [`packages/app-shell/src/mobile.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/mobile.ts)

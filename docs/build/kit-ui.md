<!-- nimi-docs: {"authority":["rule.nimi.platform.ui-design-system.p-design-002b","rule.nimi.platform.ui-design-system.p-design-005","rule.nimi.platform.ui-design-system.p-design-022a"],"sources":["kit/package.json","kit/DESIGN.md","config/platform-nimi-ui-themes.yaml","app-tools/lib/app-ast-checks.mjs"]} -->

# Build a React interface with Kit

For an export dialog over a media canvas, use Kit's accessible buttons, dialogs and light or dark themes. Kit also provides reusable features such as chat, media and generation views.

If you only need Nimi sign-in and model selection, use [App Shell](/build/app-shell). A `managed-web` or `web` app can keep its existing frontend. A `native` Electron host needs Kit's main and preload bridges. The UI components remain optional.

## 1. Install Kit and Tailwind v4 themes

Install **Tailwind CSS v4** (for example `tailwindcss` and `@tailwindcss/vite`) and a [compatible Kit version](/start/install#packages) in a React 19 project. Check that `react` and `react-dom` satisfy `^19.0.0`.

```bash
pnpm add @nimiplatform/kit@0.26.0
```

Import Tailwind CSS v4 before Kit's stylesheet and base theme files at your CSS entry point:

```css
@import 'tailwindcss';
@import '@nimiplatform/kit/ui/styles.css';
@import '@nimiplatform/kit/ui/themes/light.css';
@import '@nimiplatform/kit/ui/themes/dark.css';
/* Optional compact density preset for dense desktop workbenches: */
@import '@nimiplatform/kit/ui/themes/nimi-density-compact.css';
```

Activate dark mode by setting `data-nimi-scheme="dark"` (or the `.dark` class) on your root element, synced with App Shell's `shell.resolvedTone` (`'light' | 'dark'`). Use `--nimi-shell-accent` and `--nimi-shell-tone` for Nimi Center, and `var(--nimi-*)` semantic tokens for Kit UI. Apply brand colors with `color-mix(...)` on your own elements and leave global tokens intact. See the [v1 migration reference](/reference/manifest#v1-migration) for retired accent stylesheets.

## 2. UI primitives and `<Surface material>`

Import accessible UI primitives (built on Radix UI + Class Variance Authority) from `@nimiplatform/kit/ui`, plus helpers from `/ui/a11y` and `/ui/motion`:

```tsx
import { Button, Dialog, IconButton, Surface, cn } from '@nimiplatform/kit/ui';
import { VISUALLY_HIDDEN_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';
import { usePrefersReducedMotion } from '@nimiplatform/kit/ui/motion';
```

### Choose a material for your content

Use `<Surface material="...">` (or `data-nimi-material="<tier>"`) for panel and overlay treatments instead of hand-coding `rgba(...)` backgrounds or inline `backdrop-filter` / arbitrary `backdrop-blur-*` classes:

| Material Tier | Backdrop Blur Token | Typical Context |
| --- | --- | --- |
| `solid` | None (uses `surface.*` tones) | Forms, dense data tables, primary reading surfaces |
| `glass-thin` | `backdrop.blur_thin` | Subtle hover surfaces and lightweight overlays |
| `glass-regular` | `backdrop.blur_regular` | Drawers, floating sidebars, popovers, dropdowns |
| `glass-thick` | `backdrop.blur_strong` | Modals and dialogs over active animations or media |
| `glass-chrome` | `backdrop.blur_chrome` | Top bars, command palettes, system chrome surfaces |

```tsx
<Surface material="glass-thick" className="rounded-xl p-5">
  <h2>Export Settings</h2>
  <Button tone="primary">Export</Button>
</Surface>
```

For the full token catalog, typography scales, radii, and component composition contracts, read [`kit/DESIGN.md`](https://github.com/nimiplatform/nimi/blob/main/kit/DESIGN.md).

## 3. Public feature modules and Electron host subpaths

Import only public subpaths declared in `kit/package.json` `exports` (never deep-import `kit/**/src`):

| Category | Public Subpaths | Notes |
| --- | --- | --- |
| UI, Chrome, Motion, A11y | `@nimiplatform/kit/ui`, `/ui/app-chrome`, `/ui/icon-frame`, `/ui/motion`, `/ui/a11y` | React 19 UI primitives and window chrome helpers |
| Shared Feature Modules | `@nimiplatform/kit/features/{chat,avatar,generation,media,agent-realtime}` (+ `/headless`, `/ui`, `/runtime` where exported) | Reusable conversation, avatar, media, and generation building blocks |
| Core Utilities | `@nimiplatform/kit/core/{navigation,app-commands,audio,storage-json,app-record-storage,app-asset-media,offline-coordinator,notifications,desktop-open,openai-compat}` | Pure helpers for navigation, storage, audio, and OpenAI-compatible codecs |
| Native Electron Host (`native` carrier only) | `@nimiplatform/kit/shell/electron/{main,preload,preload-cjs,host-profile}`, `@nimiplatform/kit/shell/renderer/{bridge,bootstrap,host}` | Protected local Electron main/preload/renderer bridge; never import Electron modules into web bundles |
| Telemetry | `@nimiplatform/kit/telemetry`, `/telemetry/error-boundary` | React error boundaries and structured telemetry |

## 4. Connect account and model controls

For model selection, use `<nimi-model-pill slot-id="...">` or `shell.openCenter({ section: 'models', slotId })`. Get Nimi sign-in and session state from `@nimiplatform/app-shell`. If `nimi-app check` reports a Home-only model settings component or a removed authentication import, use the [v1 migration table](/reference/manifest#v1-migration).

## Source Basis

- [`kit/package.json`](https://github.com/nimiplatform/nimi/blob/main/kit/package.json)
- [`kit/DESIGN.md`](https://github.com/nimiplatform/nimi/blob/main/kit/DESIGN.md)
- [`kit/README.md`](https://github.com/nimiplatform/nimi/blob/main/kit/README.md)
- [`config/platform-nimi-ui-tokens.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/platform-nimi-ui-tokens.yaml)
- [`config/platform-nimi-ui-themes.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/platform-nimi-ui-themes.yaml)
- [`config/platform-nimi-ui-primitives.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/platform-nimi-ui-primitives.yaml)
- [`app-tools/lib/app-ast-checks.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-ast-checks.mjs)
- [`.nimi/spec/platform/ui-design-system.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/ui-design-system.authority.yaml)

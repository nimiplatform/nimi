# Nimi Kit

Bring a conversation, media preview or other shared UI into a React 19 App. For a native Electron App, use Kit to connect the main process and preload to Nimi Home.

For account, model and partner settings, ordinary Apps use [App Shell](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md#opening-nimi-center) and the [TypeScript SDK](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/README.md). A `managed-web` or Web App can keep its current UI framework. App Shell supplies Nimi Center, sign-in and connection status.

## Choose the pieces you need

| Task | Start here |
| --- | --- |
| Style a panel, toolbar or window | [UI primitives and themes](https://github.com/nimiplatform/nimi/blob/main/kit/ui/README.md) |
| Open settings from an App | [Partners](https://github.com/nimiplatform/nimi/blob/main/kit/features/agent-center/README.md#open-partner-settings-from-an-app) via `shell.openCenter({ section: 'agents' })` or [models](https://github.com/nimiplatform/nimi/blob/main/kit/features/model-config/README.md#open-model-settings-from-an-app) via `shell.openCenter({ section: 'models' })` |
| Give a companion a conversation view or a voice | [Chat](https://github.com/nimiplatform/nimi/blob/main/kit/features/chat/README.md), [Avatar](https://github.com/nimiplatform/nimi/blob/main/kit/features/avatar/README.md) and [Realtime](https://github.com/nimiplatform/nimi/blob/main/kit/features/agent-realtime/README.md) |
| Track a media job, display its output or read audio frames | [Generation](https://github.com/nimiplatform/nimi/blob/main/kit/features/generation/README.md) and [Core](https://github.com/nimiplatform/nimi/blob/main/kit/core/README.md) |
| Display a Realm image, character portrait or video | [Managed media](https://github.com/nimiplatform/nimi/blob/main/kit/features/media/README.md) |
| Build a management view for Home or Agent Center | [Picker](https://github.com/nimiplatform/nimi/blob/main/kit/features/model-picker/README.md) for draft choices, [Model Config](https://github.com/nimiplatform/nimi/blob/main/kit/features/model-config/README.md) for editing and saving settings |
| Add a native window or handle background calls | [Electron host](https://github.com/nimiplatform/nimi/blob/main/kit/shell/electron/README.md), [renderer bridge](https://github.com/nimiplatform/nimi/blob/main/kit/shell/renderer/README.md) and [shell commands](https://github.com/nimiplatform/nimi/blob/main/kit/shell/capabilities/README.md) |
| Log an event or contain an unexpected render error | [Telemetry](https://github.com/nimiplatform/nimi/blob/main/kit/telemetry/README.md) |

## 1. Installation & Peer Dependencies

The [native App Tools starter](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md#2-quickstart-creating-a-new-app) includes Kit, SDK and App Shell. To add Kit to an existing App, first check the App’s dependency ranges against the [published toolchain](https://docs.nimi.ai/start/install). App Shell can have a different minor version from Kit and SDK.

For a project using the current npm defaults, run

```bash
pnpm add @nimiplatform/kit @nimiplatform/sdk
```

For an older project, select compatible ranges explicitly and follow the [upgrade guide](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/references/upgrade-platform.md). When testing unpublished builds, use [matching package archives](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md#local-development-packages), including Kit's exact platform binding for native Apps.

For React components and hooks, install `react@^19` and `react-dom@^19`. Headless imports such as `@nimiplatform/kit/core/navigation`, `@nimiplatform/kit/shell/renderer/bridge` and the headless model picker work without React. Styles use Tailwind CSS v4 and CSS custom properties.

Check [the optional peers](https://github.com/nimiplatform/nimi/blob/main/kit/package.json) when you select a feature. They include `react-i18next`, `electron`, `wlipsync`, `hls.js`, `sharp` and `aliyun-rtc-sdk`.

## 2. Theming & Styling Setup

Keep Tailwind, Kit base styles and the theme in the same CSS compilation entry. Add the compact density overlay only if you want tighter spacing.

```css
@import 'tailwindcss';
@import '@nimiplatform/kit/ui/styles.css';

/* Choose a base theme: */
@import '@nimiplatform/kit/ui/themes/light.css';
/* or: @import '@nimiplatform/kit/ui/themes/dark.css'; */

/* Optional compact density overlay: */
@import '@nimiplatform/kit/ui/themes/nimi-density-compact.css';
```

See the generated design reference in [`kit/DESIGN.md`](https://github.com/nimiplatform/nimi/blob/main/kit/DESIGN.md) for tokens, materials, and visual contracts.

## 3. Public Surface Families

Import the specific subpath your App uses. [The package export map](https://github.com/nimiplatform/nimi/blob/main/kit/package.json) lists each supported entry.

| Surface Family | Subpaths | Role |
| :--- | :--- | :--- |
| **UI Primitives & Tokens** | `./ui`, `./ui/motion`, `./ui/a11y`, `./ui/app-chrome`, `./ui/icon-frame`, `./ui/styles.css`, `./ui/themes/*` | Design tokens, glass surfaces (`Surface`), buttons/tables/controls, spring motion (`NimiMotionProvider`), accessibility helpers, standard App chrome (`NimiAppChrome`), and icon frames |
| **Core (Headless)** | `./core/navigation`, `./core/app-commands`, `./core/audio`, `./core/shell-mode`, `./core/oauth`, `./core/storage-json`, `./core/json-value`, `./core/app-record-storage`, `./core/app-asset-media`, `./core/offline-coordinator`, `./core/notifications`, `./core/desktop-open`, `./core/runtime-capabilities`, `./core/sdk-contract`, `./core/openai-compat` | Framework-free shared logic: window navigation, command sets, canonical PCM audio, JSON/record/asset helpers, capability catalog, SDK boundary contract, and OpenAI-compatible codecs |
| **Features** | `./features/chat`, `./features/avatar`, `./features/agent-center`, `./features/agent-realtime`, `./features/model-config`, `./features/model-picker`, `./features/generation`, `./features/media` (plus `/headless`, `/ui`, `/runtime`, `/realm`, `/types` sub-entries) | Prebuilt domain UI and headless state for conversations, avatar presentation, Agent Center, realtime voice/text, model configuration & selection, generation jobs, and managed Realm media |
| **Official Auth** | `./auth`, `./auth/shell`, `./auth/styles.css` | Official Web Account Auth (`apps/web`) and Desktop Browser Auth Gate (`apps/desktop`). Ordinary Apps use `@nimiplatform/app-shell` instead |
| **Host & Renderer Shell** | `./shell/capabilities`, `./shell/renderer/{bridge,bootstrap,host}`, `./shell/electron/{main,host-profile,preload,preload-cjs}` | Electron main/preload carrier glue, protected-local native bridge, and host-neutral renderer bootstrap/bridge helpers |
| **Telemetry** | `./telemetry`, `./telemetry/error-boundary` | Renderer-safe event emitters and shared React error boundary |

## 4. UI Primitives Quick Examples

Use a `Surface` to group controls, give the button a visible focus ring and provide status text for screen readers. Wire actions and state to your App.

```tsx
import { Button, Surface } from '@nimiplatform/kit/ui';
import { NimiMotionProvider } from '@nimiplatform/kit/ui/motion';
import { FOCUS_RING_CLASS_NAME, VISUALLY_HIDDEN_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';

export function Panel() {
  return (
    <NimiMotionProvider>
      <Surface material="glass-regular">
        <h3>Personal AI Workspace</h3>
        <Button className={FOCUS_RING_CLASS_NAME}>Continue</Button>
        <span className={VISUALLY_HIDDEN_CLASS_NAME}>Ready</span>
      </Surface>
    </NimiMotionProvider>
  );
}
```

## 5. Architectural Boundaries

- Keep your workflow, private records and decisions about when a task is complete in your App. Use the SDK client for AI and data operations and Kit for the parts of the experience you want to share.
- Renderer code uses the injected bridge. Keep Electron main and preload imports in their respective processes. Never pass raw Runtime ports or credentials to a renderer.
- When contributing to Kit, route shared SDK types and helpers through `@nimiplatform/kit/core/sdk-contract`. The Electron host has its own restricted bridge dependencies. [Kit Auth](https://github.com/nimiplatform/nimi/blob/main/kit/auth/README.md) is for the official Web and Desktop sign-in experiences.

## Development, Preview & Verification

From a checkout of the Nimi repository, run the relevant commands at the root.

```bash
# Launch the interactive Kit component preview
pnpm kit:preview

# Build Kit and dist outputs
pnpm --filter @nimiplatform/kit build

# Run unit tests and typecheck
pnpm --filter @nimiplatform/kit typecheck
pnpm --filter @nimiplatform/kit test

# Verify Kit contracts and generated design projections
pnpm check:nimi-kit
```

## Documentation & License

- Design system projection: [`kit/DESIGN.md`](https://github.com/nimiplatform/nimi/blob/main/kit/DESIGN.md)
- Platform docs: [https://docs.nimi.ai](https://docs.nimi.ai)
- Repository: [https://github.com/nimiplatform/nimi/tree/main/kit](https://github.com/nimiplatform/nimi/tree/main/kit)
- License: [MIT](https://github.com/nimiplatform/nimi/blob/main/licenses/MIT.txt)

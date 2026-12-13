# NimiUtopia

NimiUtopia (`nimi.utopia`) is a standalone desktop App with a Chinese interface. Explore an illustrated habitat, check a companion's routine and choose whether to leave a short greeting or continue in Zhiyu.

[User guide](NIMI_APP.md) · [中文使用说明](NIMI_APP.zh.md)

## What to try after launch

- Enable autonomous life for a companion in Home. Open the scroll, select that companion and compare the current activity with their journal.
- Write a doorstep note, then choose **去织羽深聊**. Confirm you can still edit the draft in Zhiyu before sending it.
- Change the weather manually. Then choose a model for the optional scenery prompt, preview a change and confirm it separately. The scenery request uses the App's own model independently of the one the companion uses.

## Architecture & Manifest (`nimi.app.yaml`)

Desktop runs this Electron App with the native carrier, using `http://127.0.0.1:1455` for the development renderer. The React 19 UI uses Vite 8, Tailwind 4, Kit and the public SDK. `ensureNimiShellMounted` from `@nimiplatform/app-shell/runtime` mounts Nimi Center.

| [Manifest](nimi.app.yaml) field | How NimiUtopia uses it |
| --- | --- |
| `app_access` | `agent.utopia.read`, `agent.utopia.manage`, `agent.local` and `runtime.consume` support habitat management, companions and AI. |
| `ai_slots` | Optional `main` (`text.generate`) previews scenery changes. The request excludes chat history and companion memories. |
| `storage_policy` | `nimi-mediated-default` keeps validated `.utopia` habitat packs locally. |

## Development & Verification

Run `pnpm dev:prepare` from the repository root, launch Nimi Home (`pnpm dev:desktop`), sign in, and enable Developer Mode (with autonomous life enabled for at least one companion in **My partners**).

Choose a development command from `apps/utopia`, or run `pnpm --filter @nimiplatform/utopia <script>` from the repository root.

```bash
# Start under Desktop supervision (Electron carrier)
pnpm dev

# Start via App Tools default dev command
pnpm dev:shell

# Renderer-only Vite dev server on 127.0.0.1:1455 (layout debugging only)
pnpm dev:renderer

# Type-check, unit tests, and builds
pnpm typecheck
pnpm test
pnpm build
pnpm build:electron
```

See [LOCAL_DEVELOPMENT.md](../../LOCAL_DEVELOPMENT.md) for full monorepo environment setup.

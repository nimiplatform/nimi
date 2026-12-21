# Desktop development

Sign in to the intended Home, enable Developer Mode and use the App's `pnpm exec nimi-app dev` entry. Home supervises Electron for both `managed-web` and `native` Apps.

## Reuse development data

For an existing registration, run `pnpm exec nimi-app dev --list-registrations` and choose the matching entry. Launch with `pnpm exec nimi-app dev --resume <selector>`. Obtain a fresh selector after Home restarts. Never persist one or reopen by App ID or path.

When registrations exist, plain dev requires explicit selection. Non-interactive reuse requires `--resume`. Use one project folder per app ID. To switch folders, remove the old development registration in Home first. `--new-registration` cannot replace a registered project. A rejected selector is a reason to refresh the list, never to create new data.

## Verify the running App

Use only the loopback CDP target reported for that App in development. A renderer URL, an independently started Electron process or Home's own renderer cannot establish the App's protected access. Use supported native controls for system interactions. Keep CDP out of production.

Check that `<nimi-shell>` is mounted as an empty sibling and that in normal connected operation the App's own headers, sidebars and onboarding contain zero persistent Nimi status bars, connection badges or optional-slot nags; account, connection state and model settings remain inside Nimi Center (and any in-place `<nimi-model-pill>` shortcuts).

For native Windows projects missing `node_modules/electron/dist/electron.exe`, run `pnpm exec install-electron --no` in the matching package, verify the binary and retry the original launch. Keep the explicit installer in the App's dependency setup. The npm wrapper and a successful `pnpm rebuild electron` alone do not prove that the binary is present.

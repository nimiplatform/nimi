# Verify the App's user journey

Choose the App version, platform, environment and action that establish the requested result. Follow the relevant route only. Reuse the App's existing package scripts, tests and applicable evidence.

| Target | Entry |
| --- | --- |
| Desktop development (`managed-web` or `native`) | [Supervised Electron and registration reuse](acceptance-desktop.md) |
| Browser development, Hosted Web or `pc-app-tunnel` | [Web origins and PC approval](acceptance-web.md) |
| Local package, Catalog install, update or uninstall | [Installed App checks](acceptance-installed.md) |
| Android (`mobile`) | Use the App's declared `local_development.mobile.command` via `pnpm exec nimi-app dev --platform mobile`. Exercise the action on the device. For official Realm, check the system browser returns through the registered HTTPS App Link. A private-use scheme covers only explicit local Realm development. |

Use installed Nimi with official Realm for ordinary App work, source Nimi with official Realm for platform contributions and local Realm for explicit integration work. Run one Runtime at a time. Quit it before switching installations or Realm. Desktop development uses the active Home. Web and mobile `--realm local` select the App's declared local inputs and preserve the primary Runtime boundary.

## Decide what passed

- Exercise the actual App with its own permissions and original input. Inspect the result the user needs, such as a cited answer, an indexed document or a playable export. When affected, check cancellation, reconnect or account changes. After a repair, repeat the failed action.
- Distinguish command checks, live AI consumption and the final business result. Mocks can establish a contract. Model quality, platform errors and App regressions need separate attribution.
- Report the version, target, new observations, applicable earlier results and material `NOT-VERIFIED` paths with their impact. A platform fix, one App journey, first installation and a later update are distinct outcomes. Revisit prior evidence only for relevant changes, failures or concrete risks. Use existing project notes and keep necessary local output in `.nimi/local/`.

# Nimi Harness

Harness is a separate, replaceable native Electron App maintained in the Nimi workspace. Use the [root guidance](../../AGENTS.md), [Harness manifest](nimi.app.yaml) and [workspace scripts](README.md#workspace-development). For changes to App integration or release, use the [App lifecycle guide](../../app-tools/skills/nimi-app-lifecycle/SKILL.md) for the relevant scenario.

## Work in this checkout

- Keep the workspace dependencies and root lockfile. The independent App publisher's `init`, `sync`, project check and generated workflows target a standalone checkout. Do not project them into this workspace package.
- Preserve the [native host](src-electron/main.ts), the [App Shell session](src/shell/workbench-target-adapter.ts) and public SDK and Kit access. For changes to session or AI wiring, compare the native App Tools reference for the selected version.
- Runtime owns the partner's identity, context and inference. Harness owns local task execution in its Electron utility process, approvals, workspace protection and file snapshots. Check the [Harness contracts](../../.nimi/spec/harness/assistant.authority.yaml) for changes affecting these boundaries. Never replay an interrupted side effect automatically.
- Keep the user guides in `NIMI_APP.md` and `NIMI_APP.zh.md` aligned. Keep developer instructions in the README.

## Verify

Run the affected tests and `pnpm --filter @nimiplatform/harness typecheck`. For host or shared task behavior run `pnpm --filter @nimiplatform/harness test`. For interaction changes, use [Desktop-supervised acceptance](../../.agents/skills/nimi-app-acceptance/references/desktop.md) through `pnpm dev:harness`. Report unrun paths as `NOT-VERIFIED`.

For a local installation candidate or public submission, follow [native packaging and preflight](README.md#native-packaging--release-preflight). A local archive supplies no Registry approval.

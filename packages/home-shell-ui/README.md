# Layout for Nimi Home

Use this private React 19 workspace package for changes shared by [Desktop Home](../../apps/desktop/README.md) and [Nimi Home Web](../../apps/web/README.md). If you are building a third-party App, start with [App Shell](../app-shell/README.md) and optional [Kit UI](../../kit/ui/README.md).

## Compose a page

1. Load `@nimiplatform/home-shell-ui/styles.css` in the host's styles.
2. Import `HomeShellFrame` from `@nimiplatform/home-shell-ui`. Supply navigation through `HomeShellFrameProps`, `HomeShellNavGroup` and `HomeShellNavItem`.
3. Lay out the active page with `HomeStageLayout` and `HomeStageContent`. Group related controls in `HomeStageCard` or `HomeRecessedWell`. Use `HOME_STAGE_CONTENT_COLUMN_CLASS` or `resolveHomeStageContentColumnClass` for column width.

Keep navigation state, data loading and actions in the consuming App. Desktop can supply Electron behavior while Web supplies browser behavior. Shared layout code stays independent of Electron IPC, Realm and Runtime logic.

## Peer Dependencies

- `@nimiplatform/kit` (`workspace:*`)
- `react` (`^19.0.0`)
- `react-dom` (`^19.0.0`)

## Verification

Review the layout in both hosts. At the repository root, run the package checks.

```bash
pnpm --filter @nimiplatform/home-shell-ui typecheck
pnpm --filter @nimiplatform/home-shell-ui lint
pnpm --filter @nimiplatform/home-shell-ui build
```
